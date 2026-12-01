import { readFileSync } from 'node:fs';
import { parseShotAnchors, type ParsedLine } from '@ideareel/contracts';
import { regularFileInside, writeFileAtomic } from './fsx.ts';
import { ApiError } from './http.ts';
import { errorCode, isRecord, recordsOf } from './util.ts';

// The one thing the page may change in a project: the text of narration lines in storyboard.json. An edit is validated the way the
// pipeline will read it (the same anchor parser, the same 220-character limit), so a saved edit never turns a valid storyboard into one
// that `voice` refuses. This module runs no stage: the page starts `voice` and `compile` itself afterwards.

const LINE_ID = /^s\d+\.\d+\.\d+$/;
/** LineSchema.text in @ideareel/contracts */
const MAX_TEXT_CHARS = 220;
/** C0 and C1 control characters, newlines and tabs included: a narration line is one line of speech. */
const CONTROL_CHARS = /\p{Cc}/u;
const INLINE_ANCHOR = /^a[1-8]$/;

export interface LineEdit {
  id: string;
  text: string;
}

const invalid = (message: string): ApiError => new ApiError(400, 'invalid_edit', message);

/** Checks the shape of the request body and the limits that need no storyboard. Text is trimmed; nothing else about it is changed. */
export function parseEdits(body: unknown): LineEdit[] {
  if (!isRecord(body) || !Array.isArray(body.edits) || Object.keys(body).length !== 1) {
    throw invalid('send a JSON object of the form { "edits": [{ "id": "s1.1.1", "text": "..." }] }');
  }
  const seen = new Set<string>();
  return body.edits.map((entry: unknown, index) => {
    if (!isRecord(entry) || Object.keys(entry).length !== 2 || typeof entry.id !== 'string' || typeof entry.text !== 'string') {
      throw invalid(`edits[${index}] must be { "id": string, "text": string } and nothing else`);
    }
    if (!LINE_ID.test(entry.id)) throw invalid(`edits[${index}].id must be a line id such as s1.1.1`);
    if (seen.has(entry.id)) throw invalid(`line ${entry.id} appears twice in one request`);
    seen.add(entry.id);
    const text = entry.text.trim();
    if (text === '') throw invalid(`line ${entry.id}: the text may not be empty`);
    if (text.length > MAX_TEXT_CHARS) throw invalid(`line ${entry.id}: ${text.length} characters is over the ${MAX_TEXT_CHARS}-character limit`);
    if (CONTROL_CHARS.test(text)) throw invalid(`line ${entry.id}: the text must be a single line without control characters`);
    return { id: entry.id, text };
  });
}

interface ShotRef {
  shot: Record<string, unknown>;
  lines: Record<string, unknown>[];
}

interface LineRef {
  line: Record<string, unknown>;
  shot: ShotRef;
}

/** Every line of the storyboard by id with the shot it sits in. The objects belong to the parsed document, so changing them changes it. */
function indexLines(storyboard: unknown): Map<string, LineRef> {
  const byId = new Map<string, LineRef>();
  for (const scene of isRecord(storyboard) ? recordsOf(storyboard.scenes) : []) {
    for (const shot of recordsOf(scene.shots)) {
      const ref: ShotRef = { shot, lines: recordsOf(shot.lines) };
      for (const line of ref.lines) if (typeof line.id === 'string' && typeof line.text === 'string') byId.set(line.id, { line, shot: ref });
    }
  }
  return byId;
}

/** The inline anchors (a1..a8) the beats of a shot are tied to. */
function beatAnchors(shot: Record<string, unknown>): string[] {
  return recordsOf(shot.beats).flatMap((beat) => (typeof beat.at === 'string' && INLINE_ANCHOR.test(beat.at) ? [beat.at] : []));
}

/**
 * Refuses an edit that makes a shot worse than it was. Problems the shot already had do not block an edit that does not touch them (a
 * plan that needs attention can be repaired one line at a time), but a marker error or an empty line in an edited line, a new anchor
 * conflict inside the shot, or a beat that loses the marker it is tied to is refused with the line to fix.
 */
function checkShot(ref: ShotRef, edited: Map<string, string>): void {
  const before = ref.lines.map((line) => String(line.text));
  const after = ref.lines.map((line, i) => edited.get(String(line.id)) ?? before[i] ?? '');
  const reportBefore = parseShotAnchors(before);
  const reportAfter = parseShotAnchors(after);

  ref.lines.forEach((line, i) => {
    const id = String(line.id);
    const parsed = reportAfter.lines[i];
    if (!edited.has(id) || parsed === undefined) return;
    const problem = parsed.errors[0] ?? (parsed.clean === '' ? 'the line has no words, only markers' : undefined);
    if (problem !== undefined) throw invalid(`line ${id}: ${problem}`);
  });

  const known = new Set(reportBefore.errors);
  const introduced = reportAfter.errors.find((error) => !known.has(error));
  if (introduced !== undefined) throw invalid(`shot ${String(ref.shot.id)}: ${introduced}`);

  const markers = (lines: ParsedLine[]): Set<string> => new Set<string>(lines.flatMap((line) => line.anchors.map((anchor) => anchor.id)));
  const markedBefore = markers(reportBefore.lines);
  const markedAfter = markers(reportAfter.lines);
  for (const anchor of beatAnchors(ref.shot)) {
    if (markedBefore.has(anchor) && !markedAfter.has(anchor)) {
      throw invalid(`shot ${String(ref.shot.id)}: a beat is tied to {#${anchor}}, so that marker has to stay in one of the shot's lines`);
    }
  }
}

/**
 * Applies the edits to `storyboard.json` in `projectDir` and returns how many lines actually changed. Nothing is written when nothing
 * changed: the CLI judges staleness by modification time, and a no-op save must not make `voice` look out of date.
 */
export function applyLineEdits(projectDir: string, edits: LineEdit[]): number {
  const found = regularFileInside(projectDir, 'storyboard.json');
  if (found === null) throw new ApiError(404, 'storyboard_missing', 'this project has no storyboard.json yet');
  let storyboard: unknown;
  try {
    storyboard = JSON.parse(readFileSync(found.file, 'utf8'));
  } catch {
    throw new ApiError(409, 'storyboard_unreadable', 'storyboard.json is not valid JSON: fix it by hand or plan the video again');
  }

  const byId = indexLines(storyboard);
  const editedByShot = new Map<ShotRef, Map<string, string>>();
  for (const edit of edits) {
    const entry = byId.get(edit.id);
    if (entry === undefined) throw invalid(`there is no line ${edit.id} in this storyboard`);
    const group = editedByShot.get(entry.shot) ?? new Map<string, string>();
    group.set(edit.id, edit.text);
    editedByShot.set(entry.shot, group);
  }
  for (const [shot, texts] of editedByShot) checkShot(shot, texts);

  let changed = 0;
  for (const edit of edits) {
    const line = byId.get(edit.id)?.line;
    if (line === undefined || line.text === edit.text) continue;
    line.text = edit.text;
    changed += 1;
  }
  if (changed === 0) return 0;
  try {
    // the file keeps the formatting the CLI writes (2-space indent, trailing newline), so a saved edit shows up as a one-line diff
    writeFileAtomic(found.file, `${JSON.stringify(storyboard, null, 2)}\n`);
  } catch (error) {
    throw new ApiError(500, 'write_failed', `could not save storyboard.json (${errorCode(error)}); nothing was changed`);
  }
  return changed;
}
