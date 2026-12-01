// The three validators (docs/design/01 algorithm D). Each returns findings with a stable code, a JSON path, the scene and, for closed
// vocabularies, the allowed values; none throws. Layers: L1 parse (parse.ts), L2 catalog ids, L3 slot limits, L4 anchors and beats,
// L5 budgets and structure, L6 variety, L7 cast and voice, L8 text hygiene.
//
//   validateScript    stage 1: ids, cast, lines, word budget, planned variety. Findings are rooted at "script".
//   validateSceneBody stage 2: one staged scene before ids exist; everything the contracts check, plus the script lock.
//   validatePlan      the whole assembled storyboard: the contracts' validateStoryboard (L1-L5) plus what only a whole video can show.
import type { CatalogView } from '@ideareel/catalog';
import { validateStoryboard } from '@ideareel/contracts/validate';
import type { Cast, Diag, Storyboard } from '@ideareel/contracts';
import { MAX_NON_CUT_TRANSITIONS, MAX_VISUAL_IDEA_CHARS, LINES_PER_SCENE, SHOTS_PER_SCENE } from './constants.ts';
import { checkBudget } from './check-budget.ts';
import { checkCast } from './check-cast.ts';
import { canonicalSpeaker, checkLine, checkPlanShot, checkShot, type ShotEnv, type ShotFacts } from './check-shot.ts';
import { checkVariety, type ShotPos } from './check-variety.ts';
import { Findings, quote } from './findings.ts';
import { resolveId } from './ids.ts';
import type { Brief, PlannerDiag, SceneBodyWire, SceneContext, ScriptWire, ShotWire } from './types.ts';
import { cleanText, jsonPath, plural, sceneLabel } from './util.ts';
import { catalogFacts } from './vocab.ts';

const CUT = 'tr.cut';

// ---------------------------------------------------------------- stage 1

export function validateScript(script: ScriptWire, brief: Brief, view: CatalogView): PlannerDiag[] {
  const { specs, vocab } = catalogFacts(view);
  const out = new Findings({ prefix: 'script' });
  const cast = new Map<string, Cast>(script.cast.map((c) => [c.id, c]));
  const env: ShotEnv = { view, vocab, specs, out, cast };

  if (script.title.trim() === '') out.error('L5_EMPTY_FIELD', 'the title is empty', { path: 'title' });
  if (script.logline.trim() === '') out.warn('L5_EMPTY_FIELD', 'the logline is empty', { path: 'logline' });
  resolveId(out, vocab, 'palette', script.palette, 'palette');
  resolveId(out, vocab, 'mood', script.music_mood, 'music_mood');
  if (brief.styleSource !== 'default' && script.style !== brief.style) {
    out.error('L5_STYLE_MISMATCH', `the style is ${script.style}, but the user asked for ${brief.style} (${brief.styleSource === 'flag' ? 'a flag' : 'their own words'}); keep ${brief.style}`, { path: 'style', allowed: [brief.style] });
  }

  const speakers = new Set<string>();
  const sceneWords: number[] = [];
  const shots: ShotPos[] = [];
  const backgrounds: string[] = [];
  const transitions: string[] = [];

  script.scenes.forEach((scene, i) => {
    const at = `scenes[${i}]`;
    backgrounds.push(resolveId(out, vocab, 'background', scene.bg, `${at}.bg`) ?? scene.bg);
    const template = resolveId(out, vocab, 'template', scene.lead_template, `${at}.lead_template`) ?? scene.lead_template;
    const resolvedTransition = resolveId(out, vocab, 'transition', scene.transition_in, `${at}.transition_in`);
    const transition = resolvedTransition ?? scene.transition_in;
    if (resolvedTransition !== undefined) transitions.push(resolvedTransition); // an unknown id is already an error; it does not also count as a kind
    shots.push({ scene: i, shot: 0, template, camera: '', focus: '' });
    if (i === 0 && transition !== CUT) out.warn('L2_FIRST_TRANSITION', `the first scene has nothing to transition from; use ${CUT}`, { path: `${at}.transition_in`, allowed: [CUT] });

    if (scene.takeaway.trim() === '') out.warn('L5_EMPTY_FIELD', 'the takeaway is empty', { path: `${at}.takeaway` });
    if (scene.visual_idea.length > MAX_VISUAL_IDEA_CHARS) out.warn('L5_VISUAL_IDEA_LONG', `visual_idea has ${scene.visual_idea.length} characters (max ${MAX_VISUAL_IDEA_CHARS})`, { path: `${at}.visual_idea` });
    if (i === 0 && scene.kind !== 'hook') out.warn('L5_SCENE_KIND', `the first scene should be a hook, it is "${scene.kind}"`, { path: `${at}.kind`, allowed: ['hook'] });
    if (i === script.scenes.length - 1 && i > 0 && scene.kind !== 'outro' && scene.kind !== 'recap') out.warn('L5_SCENE_KIND', `the last scene should be an outro or a recap, it is "${scene.kind}"`, { path: `${at}.kind`, allowed: ['outro', 'recap'] });

    if (scene.lines.length < LINES_PER_SCENE.min || scene.lines.length > LINES_PER_SCENE.max) {
      out.error('L5_LINES_COUNT', `a scene has ${LINES_PER_SCENE.min}-${LINES_PER_SCENE.max} lines, this one has ${scene.lines.length}`, { path: `${at}.lines` });
    }
    let words = 0;
    scene.lines.forEach((line, j) => {
      words += checkLine(env, line, `${at}.lines[${j}]`, { markers: 'forbidden' });
      speakers.add(canonicalSpeaker(cast, line.speaker));
    });
    sceneWords.push(words);
  });

  const nonCut = new Set(transitions.filter((t) => t !== CUT));
  if (nonCut.size > MAX_NON_CUT_TRANSITIONS) {
    out.error('L2_TOO_MANY_TRANSITIONS', `at most ${MAX_NON_CUT_TRANSITIONS} transition types besides ${CUT}; found ${[...nonCut].join(', ')}`, { path: 'scenes', allowed: [CUT, ...[...nonCut].slice(0, MAX_NON_CUT_TRANSITIONS)] });
  }

  checkCast({ out, view, vocab, cast: script.cast, style: script.style, speakers, path: 'cast', mode: 'script' });
  checkBudget({ out, brief, sceneWords, targets: script.scenes.map((s) => s.word_target), mode: 'script' });
  checkVariety({ out, view, vocab, specs, style: script.style, backgrounds, shots, mode: 'script' });
  return out.diags;
}

// ---------------------------------------------------------------- stage 2

export function validateSceneBody(body: SceneBodyWire, ctx: SceneContext, view: CatalogView): PlannerDiag[] {
  const { specs, vocab } = catalogFacts(view);
  const scene = sceneLabel(ctx.index);
  const out = new Findings({ scene });
  const cast = new Map<string, Cast>(ctx.cast.map((c) => [c.id, c]));
  const env: ShotEnv = { view, vocab, specs, out, cast };

  if (body.shots.length < SHOTS_PER_SCENE.min || body.shots.length > SHOTS_PER_SCENE.max) {
    out.error('L5_SHOT_COUNT', `a scene has ${SHOTS_PER_SCENE.min}-${SHOTS_PER_SCENE.max} shots, this one has ${body.shots.length}`, { path: 'shots' });
  }
  const facts = body.shots.map((shot, i) => checkShot(env, shot, `shots[${i}]`));

  checkScriptLock(out, body, ctx, cast);
  checkSceneVariety(env, body, ctx, facts);
  checkSceneStage(env, body, ctx, facts);
  return out.diags;
}

/** The script lock: the staged lines, taken shot by shot, are the script's lines, word for word (markers aside). */
function checkScriptLock(out: Findings, body: SceneBodyWire, ctx: SceneContext, cast: ReadonlyMap<string, Cast>): void {
  const staged = body.shots.flatMap((shot, i) => shot.lines.map((line, j) => ({ line, path: `shots[${i}].lines[${j}]` })));
  const script = ctx.script.lines;
  if (staged.length !== script.length) {
    out.error('L5_SCRIPT_LOCK', `${plural(staged.length, 'staged line')} for ${plural(script.length, 'script line')}: copy every script line exactly once, in order, and spread them over the shots`, { path: 'shots' });
  }
  for (let k = 0; k < Math.min(staged.length, script.length); k++) {
    const { line, path } = staged[k] as (typeof staged)[number];
    const expected = script[k] as (typeof script)[number];
    if (canonicalSpeaker(cast, line.speaker) !== expected.speaker) {
      out.error('L5_SCRIPT_LOCK', `line ${k + 1} is spoken by ${quote(line.speaker)}, the script says ${quote(expected.speaker)}`, { path: `${path}.speaker`, allowed: [expected.speaker] });
    }
    if (cleanText(line.text) !== cleanText(expected.text)) {
      out.error('L5_SCRIPT_LOCK', `line ${k + 1} changes the script wording; expected ${quote(cleanText(expected.text))}`, { path: `${path}.text` });
    }
  }
}

/** Variety inside the scene and against its neighbours. Cross-scene repeats are errors only on the LATER scene; here the next scene's plan is a warning. */
function checkSceneVariety(env: ShotEnv, body: SceneBodyWire, ctx: SceneContext, facts: readonly ShotFacts[]): void {
  const { out, specs, vocab, view } = env;
  const positions: ShotPos[] = [];
  if (ctx.prevLastTemplate !== null) positions.push({ scene: ctx.index - 1, shot: 0, template: ctx.prevLastTemplate, camera: '', focus: '' });
  body.shots.forEach((shot, j) => {
    const template = facts[j]?.template;
    if (template !== undefined) positions.push({ scene: ctx.index, shot: j, template, camera: String(shot.camera.move), focus: String(shot.camera.focus) });
  });
  checkVariety({ out, view, vocab, specs, style: ctx.brief.style, backgrounds: [], shots: positions, mode: 'plan' });

  const first = facts[0]?.template;
  if (first !== undefined && first !== ctx.script.lead_template) {
    out.warn('L6_LEAD_MISMATCH', `the first shot uses ${first}, the script planned ${ctx.script.lead_template}`, { path: 'shots[0].layout.template', allowed: [ctx.script.lead_template] });
  }
  const last = facts[facts.length - 1]?.template;
  const next = ctx.nextLeadTemplate;
  const nextSpec = next === null ? undefined : specs[next];
  if (last !== undefined && next !== null && last === next && nextSpec && nextSpec.avoidRepeatWithin >= 1) {
    out.warn('L6_TEMPLATE_REPEAT', `the last shot uses ${last}, which the next scene plans to open with; pick another template here`, { path: `shots[${facts.length - 1}].layout.template` });
  }
}

/** Dialogue scenes want a reaction shot; an actor keeps their side of the screen for the whole two-shot scene. */
function checkSceneStage(env: ShotEnv, body: SceneBodyWire, ctx: SceneContext, facts: readonly ShotFacts[]): void {
  const { out, specs } = env;
  const talking = facts.some((f) => f.template !== undefined && specs[f.template]?.talkingHead);
  if (ctx.script.kind === 'dialogue' && talking && !body.shots.some((s) => s.lines.length === 0)) {
    out.warn('L7_NO_REACTION_SHOT', 'a dialogue scene needs a reaction shot: no lines, an expression beat and hold_ms of 1000 or more', { path: 'shots' });
  }
  // only a shot with two actors has sides: a close-up (reaction: center) or a host stands alone, and the rule does not apply to it
  const side = new Map<string, string>();
  body.shots.forEach((shot, i) => {
    if ((specs[shot.layout.template]?.actors?.max ?? 0) < 2) return;
    (shot.layout.actors ?? []).forEach((actor, k) => {
      const earlier = side.get(actor.who);
      if (earlier !== undefined && earlier !== actor.slot) out.warn('L7_SLOT_SWAP', `${quote(actor.who)} stood on the ${earlier} and now stands on the ${actor.slot}; keep each speaker on one side within a scene`, { path: `shots[${i}].layout.actors[${k}].slot` });
      side.set(actor.who, actor.slot);
    });
  });
}

// ---------------------------------------------------------------- the whole video

/** A contracts finding with its ref ("s2.1.beats[0]", "s2.1.layout.actors[1]", "scenes.0.shots.1") turned into a scene and a path relative to that scene. */
function fromContracts(d: Diag, sb: Storyboard): PlannerDiag {
  const diag: PlannerDiag = { ...d };
  const ref = d.ref;
  if (ref === undefined) return diag;
  const idRef = /^(s\d+)(?:\.(\d+))?(?:\.(\d+)|\.beats\[(\d+)\]|\.layout\.actors(?:\[(\d+)\])?)?$/.exec(ref);
  if (idRef) {
    const scene = sb.scenes.find((s) => s.id === idRef[1]);
    diag.scene = idRef[1];
    if (scene && idRef[2] !== undefined) {
      const shotIndex = scene.shots.findIndex((s) => s.id === `${idRef[1]}.${idRef[2]}`);
      if (shotIndex >= 0) {
        const base = `shots[${shotIndex}]`;
        const lineIndex = idRef[3] === undefined ? -1 : (scene.shots[shotIndex]?.lines.findIndex((l) => l.id === `${idRef[1]}.${idRef[2]}.${idRef[3]}`) ?? -1);
        diag.path = lineIndex >= 0 ? `${base}.lines[${lineIndex}]` : idRef[4] !== undefined ? `${base}.beats[${idRef[4]}]` : ref.includes('.layout.actors') ? `${base}.layout.actors${idRef[5] === undefined ? '' : `[${idRef[5]}]`}` : base;
      }
    }
    return diag;
  }
  const schemaRef = /^scenes\.(\d+)(?:\.(.+))?$/.exec(ref); // L1: zod's dotted path of the raw storyboard
  if (schemaRef) {
    diag.scene = sceneLabel(Number(schemaRef[1]));
    if (schemaRef[2] !== undefined) diag.path = jsonPath(...schemaRef[2].split('.').map((s) => (/^\d+$/.test(s) ? Number(s) : s)));
    return diag;
  }
  diag.path = ref; // cast.narr, meta.palette ...
  return diag;
}

export function validatePlan(storyboard: Storyboard, brief: Brief, view: CatalogView): PlannerDiag[] {
  const { specs, vocab } = catalogFacts(view);
  const result = validateStoryboard(storyboard, view);
  const diags: PlannerDiag[] = result.diags.map((d) => fromContracts(d, storyboard));
  const sb = result.storyboard;
  if (!sb) return diags; // L1 failed: nothing below makes sense

  const cast = new Map<string, Cast>(sb.cast.map((c) => [c.id, c]));
  const speakers = new Set<string>();
  const sceneWords: number[] = [];
  const shots: ShotPos[] = [];

  sb.scenes.forEach((scene, i) => {
    const out = new Findings({ scene: scene.id });
    const env: ShotEnv = { view, vocab, specs, out, cast };
    if (scene.shots.length > SHOTS_PER_SCENE.max) out.error('L5_SHOT_COUNT', `a scene has ${SHOTS_PER_SCENE.min}-${SHOTS_PER_SCENE.max} shots, this one has ${scene.shots.length}`, { path: 'shots' });
    let words = 0;
    scene.shots.forEach((shot, j) => {
      const fact = checkPlanShot(env, shot as unknown as ShotWire, `shots[${j}]`);
      words += fact.words;
      for (const s of fact.speakers) speakers.add(s);
      if (fact.template !== undefined) shots.push({ scene: i, shot: j, template: fact.template, camera: shot.camera.move, focus: shot.camera.focus });
    });
    sceneWords.push(words);
    diags.push(...out.diags);
  });

  const whole = new Findings();
  if (brief.styleSource !== 'default' && sb.meta.style !== brief.style) {
    whole.error('L5_STYLE_MISMATCH', `the style is ${sb.meta.style}, but the user asked for ${brief.style}`, { path: 'meta.style', allowed: [brief.style] });
  }
  if (sb.meta.target_seconds !== brief.targetSeconds) whole.warn('L5_TARGET_MISMATCH', `meta.target_seconds is ${sb.meta.target_seconds}, the brief says ${brief.targetSeconds}`, { path: 'meta.target_seconds' });
  const first = sb.scenes[0];
  const last = sb.scenes[sb.scenes.length - 1];
  if (first && first.kind !== 'hook') whole.warn('L5_SCENE_KIND', `the first scene should be a hook, it is "${first.kind}"`, { scene: first.id, path: 'kind', allowed: ['hook'] });
  if (last && sb.scenes.length > 1 && last.kind !== 'outro' && last.kind !== 'recap') whole.warn('L5_SCENE_KIND', `the last scene should be an outro or a recap, it is "${last.kind}"`, { scene: last.id, path: 'kind', allowed: ['outro', 'recap'] });
  checkBudget({ out: whole, brief, sceneWords, mode: 'plan' });
  checkVariety({ out: whole, view, vocab, specs, style: sb.meta.style, backgrounds: sb.scenes.map((s) => s.bg), shots, mode: 'plan' });
  checkCast({ out: whole, view, vocab, cast: sb.cast, style: sb.meta.style, speakers, path: 'cast', mode: 'plan' });
  diags.push(...whole.diags);
  return diags;
}
