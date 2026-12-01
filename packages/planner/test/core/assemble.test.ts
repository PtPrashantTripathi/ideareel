import { validateStoryboard } from '@ideareel/contracts/validate';
import type { Scene, Storyboard } from '@ideareel/contracts';
import { describe, expect, it } from 'vitest';
import {
  assembleStoryboard,
  calibrationFromFit,
  parseSceneJson,
  parseScriptJson,
  sceneContextFor,
  sceneHash,
  storyboardToWire,
  validatePlan,
  validateSceneBody,
  validateScript,
  type Provenance,
  type SceneBodyWire,
  type ScriptWire,
} from '../../src/core/index.ts';
import { briefFor, cartoon, codesOf, errorsOf, gallery, golden, goldenEraView, schemas, view, wireOf } from './helpers.ts';

// assembleStoryboard, its inverse storyboardToWire, sceneHash, sceneContextFor. The round trip is the acceptance test of the core:
// golden -> wire -> JSON text -> parse -> validate -> assemble gives back the golden, except provenance and hashes.

const provenance: Provenance = { promptVersion: 'v1', model: 'bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator', effort: 'high', catalogHash: 'abc', schemaHash: 'def', costUsd: 1.23, createdAt: '2026-11-30T12:00:00Z' };

/**
 * The storyboard in the planner's canonical form. The hand-written goldens carry empty `actors: []` and `props: []` on layouts whose
 * template has neither, and the compiler treats them as absent; the planner writes the key only when it has entries.
 */
function canonical(sb: Storyboard): Storyboard {
  const out = structuredClone(sb);
  for (const scene of out.scenes) {
    for (const shot of scene.shots) {
      for (const key of ['actors', 'props']) if (Array.isArray(shot.layout[key]) && (shot.layout[key] as unknown[]).length === 0) delete shot.layout[key];
    }
  }
  return out;
}

/** The storyboard without what assembly decides itself: provenance and scene hashes. */
function withoutDerived(sb: Storyboard): unknown {
  const out = structuredClone(sb) as Storyboard;
  out.meta.provenance = provenance;
  for (const scene of out.scenes) scene.hash = '';
  return out;
}

/** Wire -> JSON text -> parse -> validate -> assemble, the way the planner does it. */
function roundTrip(sb: Storyboard, v = view) {
  const wire = wireOf(sb, v);
  const brief = briefFor(sb);
  const script = parseScriptJson(JSON.stringify(wire.script), schemas);
  expect(script.diags).toEqual([]);
  const bodies = wire.scenes.map((body) => parseSceneJson(JSON.stringify(body), schemas));
  for (const b of bodies) expect(b.diags).toEqual([]);
  const scenes = bodies.map((b) => b.value as SceneBodyWire);
  return { brief, script: script.value as ScriptWire, scenes, assembled: assembleStoryboard({ brief, script: script.value as ScriptWire, scenes, provenance, view: v }) };
}

describe.each([
  ['the explainer golden', golden],
  ['the gallery golden', gallery],
  ['the cartoon golden', cartoon],
])('the round trip of %s', (_name, sb) => {
  it('gives back the storyboard, except provenance and hashes', () => {
    const { assembled } = roundTrip(sb);
    expect(withoutDerived(assembled)).toEqual(withoutDerived(canonical(sb)));
  });

  it('passes the contracts validator and validatePlan with no errors', () => {
    const { assembled, brief } = roundTrip(sb);
    const contracts = validateStoryboard(assembled, view);
    expect(contracts.diags).toEqual([]);
    expect(contracts.ok).toBe(true);
    const plan = validatePlan(assembled, brief, sb === golden ? goldenEraView : view);
    expect(errorsOf(plan)).toEqual([]);
  });

  it('gives every staged scene a clean bill of validation (the golden shots are long, so only the word-count rules speak)', () => {
    const { brief, scenes } = roundTrip(sb);
    scenes.forEach((body, i) => {
      const ctx = sceneContextFor(sb, i, brief);
      const errs = errorCodes(validateSceneBody(body, ctx, sb === golden ? goldenEraView : view));
      expect(errs.filter((c) => !['L5_WORDS_SHOT', 'L5_WORDS_SENTENCE'].includes(c) && !c.startsWith('L6_'))).toEqual([]);
    });
  });

  it('validates the script apart from the word budget and the variety it was not written for', () => {
    const { script, brief } = roundTrip(sb);
    const errs = errorCodes(validateScript(script, brief, sb === golden ? goldenEraView : view));
    expect(errs.filter((c) => !['L5_WORDS_SENTENCE', 'L5_SCENE_COUNT', 'L5_WORDS_SCENE'].includes(c) && !c.startsWith('L6_'))).toEqual([]);
  });

  it('is stable: wire -> assemble -> wire -> assemble changes nothing', () => {
    const first = roundTrip(sb).assembled;
    const second = roundTrip(first).assembled;
    expect(second).toEqual(first);
  });
});

const errorCodes = (diags: ReturnType<typeof validateSceneBody>): string[] => codesOf(errorsOf(diags));

describe('assembleStoryboard', () => {
  const { assembled } = roundTrip(gallery);

  it('assigns the ids: s1, s1.1, s1.1.1', () => {
    expect(assembled.scenes.map((s) => s.id)).toEqual(['s1', 's2', 's3', 's4', 's5', 's6', 's7']);
    expect(assembled.scenes[0]?.shots.map((s) => s.id)).toEqual(['s1.1']);
    expect(assembled.scenes[2]?.shots[0]?.lines.map((l) => l.id)).toEqual(['s3.1.1', 's3.1.2', 's3.1.3']);
  });

  it('writes the hint from the words and the brief pace, locked false, and a sha256 hash', () => {
    const words = [17, 31, 35, 23, 27, 33, 18];
    expect(assembled.scenes.map((s) => s.hint.words)).toEqual(words);
    expect(assembled.scenes.map((s) => s.hint.seconds)).toEqual(words.map((w) => Math.round(w / 3)));
    expect(assembled.scenes.every((s) => !s.locked)).toBe(true);
    for (const scene of assembled.scenes) expect(scene.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(new Set(assembled.scenes.map((s) => s.hash)).size).toBe(7);
  });

  it('takes the hint seconds from the calibrated pace of the brief', () => {
    const slow = { ...roundTrip(gallery).brief, budget: { ...roundTrip(gallery).brief.budget, wpm: 120 } };
    const wire = wireOf(gallery);
    const sb = assembleStoryboard({ brief: slow, script: wire.script, scenes: wire.scenes, provenance, view });
    expect(sb.scenes[1]?.hint).toEqual({ words: 31, seconds: 16 }); // 31 words at 2 words per second
  });

  it('writes meta from the brief and the script, and the provenance as given', () => {
    expect(assembled.meta).toEqual({
      title: 'How Planes Stay Up',
      logline: 'Four forces keep a hundred tons of metal in the sky.',
      style: 'explainer',
      music_mood: 'calm',
      palette: 'pal.paper',
      idea: 'how planes stay in the air',
      ask: 'about 80 seconds',
      target_seconds: 80,
      provenance,
    });
    expect(assembled.meta.provenance).not.toBe(provenance);
    expect(assembled.schema).toBe('ideareel.storyboard/1');
  });

  it('copies the cast and never aliases its inputs', () => {
    const wire = wireOf(gallery);
    const sb = assembleStoryboard({ brief: briefFor(gallery), script: wire.script, scenes: wire.scenes, provenance, view });
    wire.script.cast[0]!.name = 'changed';
    (wire.scenes[1]!.shots[0]!.layout.slots as Record<string, string>).value = 'changed';
    wire.scenes[1]!.shots[0]!.beats[0]!.sync = 'after';
    expect(sb.cast[0]?.name).toBe('Narrator');
    expect((sb.scenes[1]?.shots[0]?.layout.slots as Record<string, string>).value).toBe('900 km/h');
    expect(sb.scenes[1]?.shots[0]?.beats[0]?.sync).toBe('lead');
  });

  it('leaves optional text slots that are "" out of the layout, and actors and props when empty', () => {
    const wire = wireOf(gallery);
    (wire.scenes[0]!.shots[0]!.layout.slots as Record<string, string>).subtitle = '';
    wire.scenes[0]!.shots[0]!.beats = wire.scenes[0]!.shots[0]!.beats.filter((b) => !('target' in b) || b.target !== 'subtitle'); // a slot that is absent is no beat target
    wire.scenes[1]!.shots[0]!.layout.actors = [];
    wire.scenes[1]!.shots[0]!.layout.props = [];
    const sb = assembleStoryboard({ brief: briefFor(gallery), script: wire.script, scenes: wire.scenes, provenance, view });
    expect(sb.scenes[0]?.shots[0]?.layout).toEqual({ template: 'tpl.title', slots: { title: 'How Planes Stay Up' } });
    expect(Object.keys(sb.scenes[1]?.shots[0]?.layout ?? {})).toEqual(['template', 'slots']);
    expect(validateStoryboard(sb, view).ok).toBe(true);
  });

  it('refuses a scene count that does not match the script', () => {
    const wire = wireOf(gallery);
    expect(() => assembleStoryboard({ brief: briefFor(gallery), script: wire.script, scenes: wire.scenes.slice(1), provenance, view })).toThrow(/script has 7 scenes but 6 staged scene bodies/);
  });

  it('copies a layout of a template it does not know instead of guessing (validation is the validators job)', () => {
    const wire = wireOf(gallery);
    wire.scenes[0]!.shots[0]!.layout = { template: 'tpl.mystery', slots: { a: 'x' } };
    const sb = assembleStoryboard({ brief: briefFor(gallery), script: wire.script, scenes: wire.scenes, provenance, view });
    expect(sb.scenes[0]?.shots[0]?.layout).toEqual({ template: 'tpl.mystery', slots: { a: 'x' } });
  });
});

describe('sceneHash', () => {
  const scene = (): Scene => structuredClone(gallery.scenes[1]) as Scene;

  it('is a sha256 of the content: stable, and the same wherever the scene sits', () => {
    expect(sceneHash(scene())).toMatch(/^[0-9a-f]{64}$/);
    expect(sceneHash(scene())).toBe(sceneHash(scene()));
    const moved = scene();
    moved.id = 's9';
    moved.shots[0]!.id = 's9.1';
    moved.shots[0]!.lines.forEach((l, i) => (l.id = `s9.1.${i + 1}`));
    expect(sceneHash(moved)).toBe(sceneHash(scene()));
  });

  it('ignores the hash itself, the hint and the locked flag', () => {
    const changed = scene();
    changed.hash = 'whatever';
    changed.hint = { words: 1, seconds: 1 };
    changed.locked = true;
    expect(sceneHash(changed)).toBe(sceneHash(scene()));
  });

  it('changes with any content: wording, a slot, a beat, the camera, a pause, the background, the transition', () => {
    const base = sceneHash(scene());
    const mutations: ((s: Scene) => void)[] = [
      (s) => (s.shots[0]!.lines[0]!.text += ' more'),
      (s) => ((s.shots[0]!.layout.slots as Record<string, string>).value = '901 km/h'),
      (s) => (s.shots[0]!.beats[0]!.sync = 'after'),
      (s) => (s.shots[0]!.camera.move = 'cam.drift'),
      (s) => (s.shots[0]!.lines[0]!.pause_after_ms = 0),
      (s) => (s.shots[0]!.hold_ms = 1000),
      (s) => (s.bg = 'bg.grid'),
      (s) => (s.transition_in = 'tr.cut'),
      (s) => (s.takeaway += '!'),
      (s) => (s.kind = 'explain'),
      (s) => (s.energy = 'high'),
      (s) => (s.shots[0]!.lines[0]!.speaker = 'someone'),
    ];
    const hashes = mutations.map((m) => {
      const s = scene();
      m(s);
      return sceneHash(s);
    });
    for (const h of hashes) expect(h).not.toBe(base);
    expect(new Set(hashes).size).toBe(mutations.length);
  });
});

describe('storyboardToWire', () => {
  it('gives the script the model would have written: plain lines, the lead template of each scene', () => {
    const { script } = storyboardToWire(gallery);
    expect(script.scenes.map((s) => s.lead_template)).toEqual(['tpl.title', 'tpl.big_number', 'tpl.bullets', 'tpl.quote', 'tpl.callout', 'tpl.big_number', 'tpl.outro']);
    expect(script.scenes[0]?.lines[0]).toEqual({ speaker: 'narr', text: 'Hundreds of tons of metal, floating miles above the ground.', pause_after_ms: 250 });
    expect(script.scenes.map((s) => s.word_target)).toEqual([17, 31, 35, 23, 27, 33, 18]);
    expect(script.scenes.every((s) => s.visual_idea === '')).toBe(true);
    expect(JSON.stringify(script)).not.toContain('{#');
  });

  it('keeps the staged lines with their markers and copies the beats', () => {
    const { scenes } = storyboardToWire(gallery);
    expect(scenes[1]?.shots[0]?.lines[0]?.text).toBe('A modern airliner cruises at {#a1}about nine hundred kilometers per hour.');
    expect(scenes[1]?.shots[0]?.beats).toEqual(gallery.scenes[1]?.shots[0]?.beats);
  });

  it('fills the wire sentinels when it is given the catalog: every slot present, "" for an absent optional text slot', () => {
    const sb = structuredClone(gallery);
    delete (sb.scenes[0]!.shots[0]!.layout.slots as Record<string, string>).subtitle;
    const without = storyboardToWire(sb);
    expect((without.scenes[0]?.shots[0]?.layout.slots as Record<string, string>).subtitle).toBeUndefined();
    const withView = storyboardToWire(sb, view);
    expect(withView.scenes[0]?.shots[0]?.layout).toEqual({ template: 'tpl.title', slots: { title: 'How Planes Stay Up', subtitle: '' } });
    expect(schemas.scene.safeParse(withView.scenes[0]).success).toBe(true);
  });

  it('drops empty actors and props on templates that have none, and keeps them on talking-head templates', () => {
    const wire = storyboardToWire(gallery, view);
    expect(Object.keys(wire.scenes[0]?.shots[0]?.layout ?? {})).toEqual(['template', 'slots']);
    expect(schemas.script.safeParse(wire.script).success).toBe(true);
    for (const scene of wire.scenes) expect(schemas.scene.safeParse(scene).success).toBe(true);
  });

  it('does not alias the storyboard', () => {
    const sb = structuredClone(gallery);
    const wire = storyboardToWire(sb, view);
    wire.scenes[0]!.shots[0]!.beats[0]!.sync = 'after';
    wire.script.cast[0]!.name = 'changed';
    expect(sb.scenes[0]?.shots[0]?.beats[0]?.sync).toBe('on');
    expect(sb.cast[0]?.name).toBe('Narrator');
  });
});

describe('sceneContextFor', () => {
  const brief = briefFor(gallery);

  it('rebuilds what staging needs to know about the neighbours', () => {
    const ctx = sceneContextFor(gallery, 2, brief);
    expect(ctx.index).toBe(2);
    expect(ctx.prevLastTemplate).toBe('tpl.big_number');
    expect(ctx.nextLeadTemplate).toBe('tpl.quote');
    expect(ctx.script.lead_template).toBe('tpl.bullets');
    expect(ctx.script.lines.map((l) => l.text)).toEqual([
      'Every flying plane is in a tug of war between four forces.',
      'Lift pushes it up, and weight pulls it down.',
      'Thrust from the engines drives it forward, while drag from the air slows it.',
    ]);
    expect(ctx.cast).toEqual(gallery.cast);
    expect(ctx.brief).toBe(brief);
  });

  it('has no previous template for the first scene and no next template for the last', () => {
    expect(sceneContextFor(gallery, 0, brief)).toMatchObject({ prevLastTemplate: null, nextLeadTemplate: 'tpl.big_number' });
    expect(sceneContextFor(gallery, 6, brief)).toMatchObject({ prevLastTemplate: 'tpl.big_number', nextLeadTemplate: null });
  });

  it('uses the last shot of the previous scene when it has several', () => {
    const sb = structuredClone(gallery);
    const shot = structuredClone(sb.scenes[1]!.shots[0]!);
    shot.id = 's2.2';
    shot.layout = { template: 'tpl.quote', slots: { quote: 'Q', attribution: '' } };
    shot.lines = [];
    sb.scenes[1]!.shots.push(shot);
    expect(sceneContextFor(sb, 2, brief).prevLastTemplate).toBe('tpl.quote');
  });

  it('refuses a scene that does not exist', () => {
    expect(() => sceneContextFor(gallery, 7, brief)).toThrow(/there is no scene 7/);
  });

  it('makes the stored scene pass its own script lock', () => {
    gallery.scenes.forEach((_scene, i) => {
      const body = storyboardToWire(gallery, view).scenes[i] as SceneBodyWire;
      const diags = validateSceneBody(body, sceneContextFor(gallery, i, brief), view);
      expect(codesOf(diags)).not.toContain('L5_SCRIPT_LOCK');
    });
  });
});

describe('calibrationFromFit (see also brief.test.ts)', () => {
  it('feeds the next brief: the measured pace replaces the profile pace', () => {
    const fit = { targetS: 80, actualS: 83, devPct: 3.8, status: 'ok' as const, scenes: [], wpsByVoice: { 'voice.narrator_f': 2.7 } };
    const cal = calibrationFromFit(fit, gallery.cast);
    expect(cal).toEqual({ wpsByVoice: { 'voice.narrator_f': 2.7 } });
    expect(briefFor(gallery, cal).budget.wpm).toBe(162);
  });
});
