import { parseAnchors } from '@ideareel/contracts';
import { MAX_SCENES, MIN_SCENES, SCENE_COUNT_SLACK, type Brief, type SceneBodyWire, type ScriptSceneWire, type ScriptWire, type WireLine } from '../core/index.ts';

// User messages (docs/design/01 section 5). A scene call has two blocks:
//   run_context  everything that is the same for every scene call of a video (idea, budget, cast, the whole script table): cached 5 min;
//   scene_task   what to do with ONE scene (mode STAGE, REWRITE or FIX): never cached.
// The script call has a single uncached block. Builders are pure and deterministic: no clocks, no ids, no unsorted keys, so two scene
// calls of one run share a byte-identical run_context (the cache prefix).

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** `L2 (narr, pause 250) "text"`: JSON quoting keeps quotes and backslashes in the text unambiguous. */
export function formatLine(index: number, line: WireLine): string {
  return `L${index + 1} (${line.speaker}, pause ${line.pause_after_ms}) ${JSON.stringify(line.text)}`;
}

const formatLines = (lines: readonly WireLine[], indent = ''): string => lines.map((line, i) => `${indent}${formatLine(i, line)}`).join('\n');

// ---------------------------------------------------------------- the script call

const SCRIPT_PREFIX = 'SCRIPT TASK';

function styleNote(brief: Brief): string {
  switch (brief.styleSource) {
    case 'flag':
      return 'fixed: the user chose it';
    case 'parsed':
      return "fixed: it follows from the user's own words";
    case 'default':
      return 'default: choose "cartoon" or "mixed" only if the idea clearly calls for characters';
  }
}

/** The user message of the script call: the idea, the budget and what to aim for. */
export function buildScriptTask(brief: Brief): string {
  const n = brief.budget.sceneCount;
  const low = Math.max(MIN_SCENES, n - SCENE_COUNT_SLACK);
  const high = Math.min(MAX_SCENES, n + SCENE_COUNT_SLACK);
  const targets = brief.budget.perScene.map((words, i) => `s${i + 1} ${words}`).join(', ');
  return [
    SCRIPT_PREFIX,
    `IDEA: ${oneLine(brief.idea)}`,
    `ASK: ${oneLine(brief.ask) || '(none)'}`,
    `TARGET: ${brief.targetSeconds} s | WORD_BUDGET: ${brief.budget.words} words in total at ${brief.budget.wpm} words per minute`,
    `SCENES: aim for ${n} (${low} to ${high} are accepted)`,
    `WORD_TARGET per scene: ${targets}`,
    `STYLE: ${brief.style} (${styleNote(brief)}) | TONE: ${brief.tone}`,
    'Write the script now.',
  ].join('\n');
}

export interface ScriptFixInput {
  /** Which attempt this is (2 = the first re-call) and how many there are. */
  attempt: number;
  maxAttempts: number;
  /** formatRepairErrors() of the findings. */
  errors: string;
  /** The previous script when it parsed; otherwise null (the model starts from the task). */
  previous: ScriptWire | null;
}

/** The user message of a script re-call: the task again, the errors and the previous script. */
export function buildScriptFixTask(brief: Brief, fix: ScriptFixInput): string {
  const head = `${SCRIPT_PREFIX} (attempt ${fix.attempt} of ${fix.maxAttempts}): your previous answer had errors.`;
  const body =
    fix.previous === null
      ? 'It could not be used at all, so write the whole script again from the task below, avoiding these errors.'
      : 'Return the whole script again with the errors fixed. Keep every scene and field the errors do not concern, and keep the number of scenes unless an error is about it.';
  const previous = fix.previous === null ? [] : ['PREVIOUS SCRIPT (JSON):', JSON.stringify(fix.previous)];
  return [head, body, 'ERRORS:', fix.errors, ...previous, '', buildScriptTask(brief)].join('\n');
}

// ---------------------------------------------------------------- run_context

/** The cached, per-video part of a scene call: idea, budget, cast and the whole script as a table. */
export function buildRunContext(brief: Brief, script: ScriptWire): string {
  const cast = script.cast.map((c) => `- ${c.id} | ${c.name} | ${c.role} | char ${c.char} | variant ${c.variant} | ${c.voice}`);
  const scenes = script.scenes.map((scene, i) => [
    `[s${i + 1}] ${scene.kind} | bg ${scene.bg} | lead ${scene.lead_template} | energy ${scene.energy} | in ${scene.transition_in} | ~${scene.word_target} words`,
    `  takeaway: ${oneLine(scene.takeaway)}`,
    ...(scene.visual_idea.trim() === '' ? [] : [`  visual idea: ${oneLine(scene.visual_idea)}`]),
    formatLines(scene.lines, '  '),
  ]);
  return [
    'RUN CONTEXT (read-only; the same for every scene of this video)',
    `IDEA: ${oneLine(brief.idea)}`,
    `ASK: ${oneLine(brief.ask) || '(none)'}`,
    `TARGET: ${brief.targetSeconds} s | WORD_BUDGET: ${brief.budget.words} words at ${brief.budget.wpm} words per minute | SCENES: ${script.scenes.length}`,
    `STYLE: ${script.style} | TONE: ${brief.tone}`,
    `TITLE: ${oneLine(script.title)} | MUSIC: ${script.music_mood} | PALETTE: ${script.palette}`,
    'CAST:',
    ...cast,
    'SCRIPT:',
    ...scenes.flat(),
  ].join('\n');
}

// ---------------------------------------------------------------- scene_task

/** The facts every scene task starts with. */
export interface SceneFacts {
  /** "s3" */
  sceneId: string;
  /** Number of scenes in the video. */
  total: number;
  scene: ScriptSceneWire;
  prevLastTemplate: string | null;
  nextLeadTemplate: string | null;
}

/** A neighbouring scene shown read-only so a rewrite keeps the story continuous. */
export interface Neighbour {
  relation: 'previous' | 'next';
  id: string;
  kind: string;
  /** Template of the neighbour's last shot (previous) or first shot (next). */
  template: string;
  lines: WireLine[];
}

export type SceneTask =
  | { mode: 'STAGE' }
  | { mode: 'REWRITE'; instruction: string; current: SceneBodyWire; neighbours: Neighbour[] }
  | { mode: 'FIX'; attempt: number; maxAttempts: number; errors: string; current: SceneBodyWire | null };

const spokenWords = (lines: readonly WireLine[]): number => lines.reduce((sum, line) => sum + parseAnchors(line.text).words.length, 0);

function factsBlock(f: SceneFacts): string[] {
  const s = f.scene;
  return [
    `Background (fixed): ${s.bg} | Energy: ${s.energy} | Transition into the scene (fixed): ${s.transition_in}`,
    `Takeaway: ${oneLine(s.takeaway)}`,
    ...(s.visual_idea.trim() === '' ? [] : [`Visual idea: ${oneLine(s.visual_idea)}`]),
    `Planned lead template: ${s.lead_template}. Previous scene's last template: ${f.prevLastTemplate ?? 'none (first scene)'}. Next scene's lead template: ${f.nextLeadTemplate ?? 'none (last scene)'}.`,
  ];
}

/** The uncached last block of a scene call. */
export function buildSceneTask(f: SceneFacts, task: SceneTask): string {
  const header = `${task.mode} ${f.sceneId} of ${f.total}`;
  const scripted = formatLines(f.scene.lines);
  switch (task.mode) {
    case 'STAGE':
      return [
        header,
        ...factsBlock(f),
        'Lines of the script (copy speaker, text and pause_after_ms exactly; only insert {#aN} markers):',
        scripted,
      ].join('\n');
    case 'REWRITE':
      return [
        `${header} - instruction: ${JSON.stringify(oneLine(task.instruction))}`,
        ...factsBlock(f),
        `Current staging of this scene (${spokenWords(task.current.shots.flatMap((s) => s.lines))} spoken words), JSON:`,
        JSON.stringify(task.current),
        ...(task.neighbours.length === 0
          ? []
          : [
              'Neighbouring scenes (read-only, for continuity):',
              ...task.neighbours.map((n) => `- ${n.relation} ${n.id} (${n.kind}, ${n.relation === 'previous' ? 'last' : 'first'} template ${n.template}):\n${formatLines(n.lines, '    ')}`),
            ]),
        'Return the whole scene staged again. You may rewrite the lines as the instruction says, and the new lines become the script of this scene; keep the facts correct and the wording short.',
      ].join('\n');
    case 'FIX':
      return [
        `${header} (attempt ${task.attempt} of ${task.maxAttempts})`,
        ...factsBlock(f),
        'ERRORS in your last answer for this scene:',
        task.errors,
        ...(task.current === null
          ? ['Your last answer could not be used at all. Stage the scene again from the lines below, avoiding these errors.']
          : ['Your last answer (JSON):', JSON.stringify(task.current)]),
        'Lines of the script (read-only; the staged wording must match them unless an error is about the wording):',
        scripted,
        task.current === null
          ? 'Return the whole scene.'
          : 'Return the whole corrected scene. Change only what the errors require; do not alter wording unless an error concerns it.',
      ].join('\n');
  }
}
