import { validateStoryboard } from '@ideareel/contracts/validate';
import { describe, expect, it } from 'vitest';
import { assembleStoryboard, autofixScene, FINDING_CODES, parseSceneJson, sceneContextFor, validateSceneBody, type PlannerDiag, type SceneBodyWire, type SceneContext } from '../../src/core/index.ts';
import { briefFor, cartoon, codesOf, errorCodes, schemas, view, wireOf } from './helpers.ts';

// The stage of a talking-head scene in the staging check: the contracts' actor and actor-beat findings with scene-relative paths, the
// speaker-on-stage rule, the reaction shot and the sides an actor keeps. Every mutation must raise its own code at its own path, and the
// same code must come back from the contracts' validator once the scene is assembled.

const brief = briefFor(cartoon);
const ctxOf = (index: number): SceneContext => sceneContextFor(cartoon, index, brief);
/** Scene 2: a dialogue two-shot (look, expr, emote beats) and a silent reaction. Scene 4: a two-shot with a point beat. Scene 6: the host. */
const sceneOf = (index: number): SceneBodyWire => wireOf(cartoon).scenes[index] as SceneBodyWire;
const find = (diags: readonly PlannerDiag[], code: string): PlannerDiag | undefined => diags.find((d) => d.code === code);

/** The contracts' verdict on the staged scene once it is part of a whole video (the other scenes are the golden's). */
function contractErrors(body: SceneBodyWire, index: number): string[] {
  const wire = wireOf(cartoon);
  wire.scenes[index] = body;
  const sb = assembleStoryboard({ brief, script: wire.script, scenes: wire.scenes, provenance: cartoon.meta.provenance, view });
  return validateStoryboard(sb, view)
    .diags.filter((d) => d.level === 'error')
    .map((d) => d.code);
}

describe('the cartoon scenes', () => {
  it.each(cartoon.scenes.map((s, i) => [s.id, i] as const))('%s is staged without a single finding', (_id, index) => {
    expect(validateSceneBody(sceneOf(index), ctxOf(index), view)).toEqual([]);
  });

  it('is accepted by autofix without a change, and by the scene schema without a finding', () => {
    for (let i = 0; i < cartoon.scenes.length; i++) {
      expect(autofixScene(sceneOf(i), ctxOf(i), view).fixes).toEqual([]);
      expect(parseSceneJson(JSON.stringify(sceneOf(i)), schemas).diags).toEqual([]);
    }
  });
});

describe('mutation: the actors of a shot', () => {
  type Actor = { who: string; slot: string; pose: string; expr: string; facing: string };
  const actorsOf = (body: SceneBodyWire, shot = 0): Actor[] => body.shots[shot]!.layout.actors as unknown as Actor[];

  const cases: [string, (b: SceneBodyWire) => void, string, string, string][] = [
    ['a pose the character does not have', (b) => (actorsOf(b)[0]!.pose = 'pose.moonwalk'), 'L2_UNKNOWN_ID', 'shots[0].layout.actors[0].pose', 'L2_UNKNOWN_ID'],
    ['an expression the character does not have', (b) => (actorsOf(b)[1]!.expr = 'expr.furious'), 'L2_UNKNOWN_ID', 'shots[0].layout.actors[1].expr', 'L2_UNKNOWN_ID'],
    ['a slot the template does not have', (b) => (actorsOf(b)[1]!.slot = 'center'), 'L3_ACTOR_SLOT', 'shots[0].layout.actors[1].slot', 'L3_ACTOR_SLOT'],
    ['two actors on one slot', (b) => (actorsOf(b)[1]!.slot = 'left'), 'L3_ACTOR_SLOT', 'shots[0].layout.actors[1].slot', 'L3_ACTOR_SLOT'],
    ['one actor where two are needed', (b) => actorsOf(b).pop(), 'L3_ACTOR_COUNT', 'shots[0].layout.actors', 'L3_ACTOR_COUNT'],
    ['a narrator without a character on stage', (b) => (actorsOf(b)[0]!.who = 'narr'), 'L7_ACTOR_NO_CHARACTER', 'shots[0].layout.actors[0].who', 'L7_ACTOR_NO_CHARACTER'],
    ['someone who is not in the cast', (b) => (actorsOf(b)[1]!.who = 'zed'), 'L7_UNKNOWN_ACTOR', 'shots[0].layout.actors[1].who', 'L7_UNKNOWN_ACTOR'],
    ['the same actor twice', (b) => (actorsOf(b)[1]!.who = 'alex'), 'L7_ACTOR_DUP', 'shots[0].layout.actors[1].who', 'L7_ACTOR_DUP'],
  ];

  it.each(cases)('%s raises %s at its path, the same code the contracts raise after assembly', (_name, mutate, code, path, contractCode) => {
    const body = sceneOf(1);
    mutate(body);
    const hit = find(validateSceneBody(body, ctxOf(1), view), code);
    expect(hit, JSON.stringify(validateSceneBody(body, ctxOf(1), view))).toMatchObject({ level: 'error', scene: 's2', path });
    expect(contractErrors(body, 1)).toContain(contractCode);
    expect(Object.keys(FINDING_CODES)).toContain(code);
  });

  it('lists what would have been right: the character\'s own poses, the template\'s slots', () => {
    const pose = sceneOf(1);
    actorsOf(pose)[0]!.pose = 'pose.moonwalk';
    expect(find(validateSceneBody(pose, ctxOf(1), view), 'L2_UNKNOWN_ID')?.allowed).toEqual(view.character('char.alex').poses.slice(0, 20));
    const slot = sceneOf(1);
    actorsOf(slot)[1]!.slot = 'middle';
    expect(find(validateSceneBody(slot, ctxOf(1), view), 'L3_ACTOR_SLOT')?.allowed).toEqual(['left', 'right']);
  });

  it('a speaker with a body who is not on stage raises L7_SPEAKER_OFF_STAGE (only the planner checks that)', () => {
    const body = sceneOf(1);
    body.shots[0]!.lines[1]!.speaker = 'narr'; // narr has no body: fine
    body.shots[0]!.lines[0]!.speaker = 'sam';
    actorsOf(body).splice(0, 1, { who: 'alex', slot: 'left', pose: 'pose.talk', expr: 'expr.happy', facing: 'auto' });
    expect(codesOf(validateSceneBody(body, ctxOf(1), view))).not.toContain('L7_SPEAKER_OFF_STAGE');
    body.shots[1]!.lines = [{ speaker: 'alex', text: 'Wait, what?', pause_after_ms: 250 }]; // the reaction shot shows sam only
    expect(find(validateSceneBody(body, ctxOf(1), view), 'L7_SPEAKER_OFF_STAGE')).toMatchObject({ level: 'error', path: 'shots[1].layout.actors' });
  });

  it('a template without a stage takes no actors', () => {
    const body = sceneOf(2); // the callout
    (body.shots[0]!.layout as { actors?: unknown[] }).actors = [{ who: 'alex', slot: 'left', pose: 'pose.talk', expr: 'expr.happy', facing: 'auto' }];
    expect(find(validateSceneBody(body, ctxOf(2), view), 'L3_LAYOUT')).toMatchObject({ level: 'error', path: 'shots[0].layout.actors' });
  });
});

describe('mutation: the beats of an actor', () => {
  type ValueBeat = { at: string; sync: string; act: string; who: string; value: string };
  const beatOf = (body: SceneBodyWire, shot: number, i: number): ValueBeat => body.shots[shot]!.beats[i] as unknown as ValueBeat;

  const cases: [string, (b: SceneBodyWire) => void, string, string][] = [
    ['an unknown expression', (b) => (beatOf(b, 0, 1).value = 'expr.sad-ish'), 'L4_BEAT_VALUE', 'shots[0].beats[1].value'],
    ['an emote that is not an emote of the character', (b) => (beatOf(b, 0, 3).value = 'emote.party'), 'L4_BEAT_VALUE', 'shots[0].beats[3].value'],
    ['a gaze that is not one', (b) => (beatOf(b, 0, 0).value = 'backwards'), 'L4_BEAT_VALUE', 'shots[0].beats[0].value'],
    ['someone who is not in the cast', (b) => (beatOf(b, 0, 2).who = 'zed'), 'L7_UNKNOWN_ACTOR', 'shots[0].beats[2].who'],
    ['someone who is in the cast but not on stage in this shot', (b) => (beatOf(b, 1, 0).who = 'alex'), 'L7_BEAT_OFF_STAGE', 'shots[1].beats[0].who'],
  ];

  it.each(cases)('%s raises %s at its path, the same code the contracts raise after assembly', (_name, mutate, code, path) => {
    const body = sceneOf(1);
    mutate(body);
    expect(find(validateSceneBody(body, ctxOf(1), view), code)).toMatchObject({ level: 'error', scene: 's2', path });
    expect(contractErrors(body, 1)).toContain(code);
    expect(Object.keys(FINDING_CODES)).toContain(code);
  });

  it('shows the list of the act, not of any other: a gaze offers viewer, left, right, up, down', () => {
    const body = sceneOf(1);
    beatOf(body, 0, 0).value = 'sideways';
    expect(find(validateSceneBody(body, ctxOf(1), view), 'L4_BEAT_VALUE')?.allowed).toEqual(['viewer', 'left', 'right', 'up', 'down']);
  });

  it('a point beat may aim at an actor slot that is occupied, and at nothing else that is not in the layout', () => {
    const body = sceneOf(3); // alex points at "right" (sam)
    expect(errorCodes(validateSceneBody(body, ctxOf(3), view))).toEqual([]);
    const point = body.shots[0]!.beats.find((b) => b.act === 'point') as unknown as { target: string };
    point.target = 'center';
    expect(find(validateSceneBody(body, ctxOf(3), view), 'L4_BEAT_TARGET_ILLEGAL')).toMatchObject({ level: 'error', path: 'shots[0].beats[2].target' });
    point.target = 'headline'; // a target of another template
    expect(codesOf(validateSceneBody(body, ctxOf(3), view))).toContain('L4_BEAT_TARGET_ILLEGAL');
  });

  it('the camera may focus on an occupied actor slot, not on an empty one', () => {
    const body = sceneOf(5); // the host
    body.shots[0]!.camera.focus = 'host';
    expect(errorCodes(validateSceneBody(body, ctxOf(5), view))).toEqual([]);
    body.shots[0]!.camera.focus = 'left';
    expect(find(validateSceneBody(body, ctxOf(5), view), 'L4_BEAT_TARGET_ILLEGAL')).toMatchObject({ path: 'shots[0].camera.focus' });
  });
});

describe('a dialogue scene (L7)', () => {
  it('without a silent shot raises the reaction-shot warning; with one it does not', () => {
    const body = sceneOf(1);
    expect(codesOf(validateSceneBody(body, ctxOf(1), view))).not.toContain('L7_NO_REACTION_SHOT');
    body.shots.pop();
    expect(find(validateSceneBody(body, ctxOf(1), view), 'L7_NO_REACTION_SHOT')).toMatchObject({ level: 'warn', path: 'shots' });
  });

  it('keeps each actor on one side of a two-shot, but a close-up on the center is not a side', () => {
    const body = sceneOf(1);
    expect(codesOf(validateSceneBody(body, ctxOf(1), view))).not.toContain('L7_SLOT_SWAP'); // sam: right, then center in the reaction
    const second = structuredClone(body.shots[0]!);
    const actors = second.layout.actors!;
    [actors[0]!.slot, actors[1]!.slot] = ['right', 'left'];
    body.shots.splice(1, 0, second);
    expect(find(validateSceneBody(body, ctxOf(1), view), 'L7_SLOT_SWAP')).toMatchObject({ level: 'warn', path: 'shots[1].layout.actors[0].slot' });
  });
});

describe('autofix of poses, expressions, emotes and gazes', () => {
  it('writes them in lower case and snaps a near miss to the unique nearest name, in actors and in beats alike', () => {
    const body = sceneOf(1);
    const actors = body.shots[0]!.layout.actors!;
    actors[0]!.pose = 'POSE.Talk';
    actors[1]!.expr = 'expr.neutrall';
    const beats = body.shots[0]!.beats as unknown as { value: string }[];
    beats[0]!.value = 'Left'; // a look beat
    beats[3]!.value = 'Emote.Exclaim';
    const out = autofixScene(body, ctxOf(1), view);
    expect(out.body).toEqual(sceneOf(1));
    expect(out.fixes).toHaveLength(4);
    expect(autofixScene(out.body, ctxOf(1), view).fixes).toEqual([]);
  });

  it('leaves a value alone when it belongs to another act\'s list: an expression in a pose beat is for the validator to report', () => {
    const body = sceneOf(1);
    const beat = body.shots[1]!.beats[0] as unknown as { act: string; value: string };
    beat.act = 'pose';
    beat.value = 'expr.smug';
    expect(autofixScene(body, ctxOf(1), view).fixes).toEqual([]);
    expect(errorCodes(validateSceneBody(body, ctxOf(1), view))).toContain('L4_BEAT_VALUE');
  });
});
