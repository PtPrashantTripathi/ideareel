// storyboard.md: the human review view of a storyboard (docs/design/01 section 9). Generated from storyboard.json on every plan, validate
// and compile, never edited by hand. Per scene a heading, per shot a table of its slots, the lines with each anchor shown on its word
// as **[a1 sunlight]**, and the beat list; warnings on top. Pure and deterministic, so the output can be snapshot-tested.
import type { Beat, FitReport, Shot, Storyboard } from '@ideareel/contracts';
import { parseAnchors } from '@ideareel/contracts';
import type { PlannerDiag } from './types.ts';
import { countWords, isRecord } from './util.ts';

const cell = (text: string): string => text.replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');

/** "The {#a1}bill goes {#a2}{#a3}now {#a4}" -> "The **[a1 bill]** goes **[a2 a3 now]** **[a4 end]**" */
export function renderAnchoredLine(text: string): string {
  const parsed = parseAnchors(text);
  const at = (index: number): string[] => parsed.anchors.filter((a) => a.wordIndex === index).map((a) => a.id);
  const parts = parsed.words.map((word, i) => {
    const ids = at(i);
    return ids.length === 0 ? word : `**[${ids.join(' ')} ${word}]**`;
  });
  const trailing = at(parsed.words.length);
  if (trailing.length > 0) parts.push(`**[${trailing.join(' ')} end]**`);
  return parts.join(' ');
}

function describeBeat(beat: Beat): string {
  const b = beat as Record<string, unknown>;
  const detail = (() => {
    switch (beat.act) {
      case 'reveal':
        return `reveal ${beat.target}`;
      case 'emphasize':
        return `emphasize ${beat.target} ${beat.style}`;
      case 'point':
        return `point ${beat.who} at ${beat.target}`;
      case 'sfx':
        return `sfx ${beat.ref}`;
      case 'camera':
        return `camera ${beat.move} on ${beat.focus}`;
      default:
        return `${beat.act} ${String(b.who)} ${String(b.value)}`;
    }
  })();
  return `${beat.at} -> ${detail} (${beat.sync})`;
}

function slotRows(layout: Record<string, unknown>): string[] {
  const rows: string[] = [];
  const slots = isRecord(layout.slots) ? layout.slots : {};
  for (const [key, value] of Object.entries(slots)) {
    if (typeof value === 'string') rows.push(`| ${key} | ${cell(value)} |`);
    else if (Array.isArray(value)) {
      value.forEach((item, i) => {
        const entry = isRecord(item) ? item : {};
        const icon = typeof entry.icon === 'string' ? ` (${entry.icon})` : '';
        rows.push(`| ${key}[${i + 1}] | ${cell(String(entry.text ?? ''))}${icon} |`);
      });
    }
  }
  return rows;
}

function renderShot(shot: Shot): string[] {
  const out = [`### ${shot.id}: ${String(shot.layout.template)}, camera ${shot.camera.move} on ${shot.camera.focus}, hold ${shot.hold_ms} ms`, ''];
  const rows = slotRows(shot.layout);
  if (rows.length > 0) out.push('| slot | text |', '|---|---|', ...rows, '');
  const actors = Array.isArray(shot.layout.actors) ? shot.layout.actors.filter(isRecord) : [];
  if (actors.length > 0) out.push(`Actors: ${actors.map((a) => `${String(a.who)} (${String(a.slot)}, ${String(a.pose)}, ${String(a.expr)})`).join(', ')}`, '');
  const props = Array.isArray(shot.layout.props) ? shot.layout.props.filter(isRecord) : [];
  if (props.length > 0) out.push(`Props: ${props.map((p) => `${String(p.ref)} (${String(p.slot)}${p.held_by ? `, held by ${String(p.held_by)}` : ''})`).join(', ')}`, '');
  if (shot.lines.length === 0) out.push('*(silent shot)*', '');
  shot.lines.forEach((line, i) => out.push(`${i + 1}. **${line.speaker}**: ${renderAnchoredLine(line.text)} *(pause ${line.pause_after_ms} ms)*`));
  if (shot.lines.length > 0) out.push('');
  if (shot.beats.length > 0) out.push('Beats:', ...shot.beats.map((b) => `- ${describeBeat(b)}`), '');
  return out;
}

function renderFit(fit: FitReport): string[] {
  const rows = fit.scenes.map((s) => `| ${s.id} | ${s.words} | ${s.voiceSeconds.toFixed(1)} | ${(s.frames / 30).toFixed(1)} |`);
  const rates = Object.entries(fit.wpsByVoice).map(([voice, wps]) => `${voice} ${wps.toFixed(2)} words/s`);
  return [
    '## Duration fit',
    '',
    `Target ${fit.targetS} s, actual ${fit.actualS.toFixed(1)} s (${fit.devPct >= 0 ? '+' : ''}${fit.devPct.toFixed(1)}%): ${fit.status}.${rates.length > 0 ? ` Measured: ${rates.join(', ')}.` : ''}`,
    '',
    '| scene | words | voice s | scene s |',
    '|---|---|---|---|',
    ...rows,
    '',
  ];
}

export function renderStoryboardMarkdown(storyboard: Storyboard, opts: { diags?: PlannerDiag[]; fit?: FitReport } = {}): string {
  const { meta } = storyboard;
  const words = storyboard.scenes.reduce((n, scene) => n + scene.shots.reduce((m, shot) => m + shot.lines.reduce((k, line) => k + countWords(line.text), 0), 0), 0);
  const seconds = storyboard.scenes.reduce((n, scene) => n + scene.hint.seconds, 0);
  const out: string[] = [`# ${meta.title}`, '', `> ${meta.logline}`, ''];
  out.push(
    `Idea: ${meta.idea}${meta.ask === '' ? '' : ` | Ask: ${meta.ask}`}`,
    '',
    `Style ${meta.style}, mood ${meta.music_mood}, palette ${meta.palette}. Target ${meta.target_seconds} s. ${storyboard.scenes.length} scenes, ${words} spoken words, about ${seconds} s of speech.`,
    '',
  );

  const shown = (opts.diags ?? []).filter((d) => d.level !== 'info');
  if (shown.length > 0) {
    out.push(`## Warnings (${shown.length})`, '');
    for (const d of shown) {
      const where = [d.scene, d.path].filter((x) => x !== undefined && x !== '').join(' ');
      out.push(`- **${d.level}** \`${d.code}\`${where === '' ? '' : ` ${where}`}: ${d.msg}`);
    }
    out.push('');
  }

  out.push('## Cast', '', '| id | name | role | character | variant | voice |', '|---|---|---|---|---|---|');
  for (const c of storyboard.cast) out.push(`| ${c.id} | ${cell(c.name)} | ${c.role} | ${c.char} | ${c.char === 'none' ? '-' : c.variant} | ${c.voice} |`);
  out.push('');

  for (const scene of storyboard.scenes) {
    out.push(`## ${scene.id}: ${scene.kind} (${scene.bg}, ${scene.transition_in}, energy ${scene.energy}, about ${scene.hint.seconds} s, ${scene.hint.words} words${scene.locked ? ', locked' : ''})`, '');
    if (scene.takeaway !== '') out.push(`Takeaway: ${scene.takeaway}`, '');
    for (const shot of scene.shots) out.push(...renderShot(shot));
  }
  if (opts.fit) out.push(...renderFit(opts.fit));
  return `${out.join('\n').trimEnd()}\n`;
}
