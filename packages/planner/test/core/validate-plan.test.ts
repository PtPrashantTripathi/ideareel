import { catalogView, type AnyManifest, type CatalogView } from '@ideareel/catalog';
import { validateStoryboard } from '@ideareel/contracts/validate';
import type { Storyboard } from '@ideareel/contracts';
import { describe, expect, it } from 'vitest';
import { parseAsk, validatePlan, type Brief, type PlannerDiag } from '../../src/core/index.ts';
import { briefFor, cartoon, catalog, codesOf, errorsOf, gallery, golden, goldenEraView, syntheticCatalog, twoCameraView, view } from './helpers.ts';

// validatePlan: the whole assembled storyboard. The contracts' validateStoryboard (L1-L5) plus the budgets, variety, cast and hygiene
// that only a whole video can show. Both golden storyboards must pass without errors.

const find = (diags: readonly PlannerDiag[], code: string, scene?: string): PlannerDiag | undefined => diags.find((d) => d.code === code && (scene === undefined || d.scene === scene));
const fresh = (sb: Storyboard): Storyboard => structuredClone(sb);
const summary = (diags: readonly PlannerDiag[]): string[] => diags.map((d) => `${d.level} ${d.code} ${d.scene ?? '-'} ${d.path ?? '-'}`);

describe('the golden storyboards', () => {
  it('the gallery storyboard (all six templates, four backgrounds) has no errors on the real catalog', () => {
    const diags = validatePlan(gallery, briefFor(gallery), twoCameraView);
    expect(errorsOf(diags)).toEqual([]);
    expect(summary(diags)).toEqual(['warn L5_WORDS_TOTAL - -']);
  });

  it('the explainer storyboard has no errors on the catalog it was written for (three templates, two backgrounds)', () => {
    const diags = validatePlan(golden, briefFor(golden), goldenEraView);
    expect(errorsOf(diags)).toEqual([]);
    expect(summary(diags)).toEqual(['warn L5_SCENE_COUNT - -', 'warn L5_WORDS_HOOK s1 -', 'warn L5_WORDS_SCENE s3 -']);
  });

  it('...but the real catalog offers other templates, so its four bullets scenes in a row are errors: the variety rules scale up with the catalog', () => {
    const diags = validatePlan(golden, briefFor(golden), view);
    expect(summary(errorsOf(diags))).toEqual(['error L6_TEMPLATE_REPEAT s3 shots[0].layout.template', 'error L6_TEMPLATE_REPEAT s4 shots[0].layout.template', 'error L6_TEMPLATE_REPEAT s5 shots[0].layout.template']);
    expect(find(diags, 'L6_TEMPLATE_SHARE')?.msg).toBe('tpl.bullets takes 4 of 4 shots (at most 2); vary the templates');
    expect(find(diags, 'L6_BG_VARIETY')?.level).toBe('warn'); // a scene-level choice: only the script can change it, so it is not an error here
  });

  it('the cartoon storyboard (Alex and Sam: all three talking-head templates, a voice-only narrator, four explainer templates) has no findings at all', () => {
    const brief = briefFor(cartoon);
    expect(brief).toMatchObject({ style: 'cartoon', styleSource: 'parsed', targetSeconds: 75, budget: { profile: 'cartoon', sceneCount: 8, words: 172 } });
    expect(validatePlan(cartoon, brief, twoCameraView)).toEqual([]);
  });

  it('is clean under a catalog four times the size (a superset of the real one) for the gallery and the cartoon', () => {
    const big = catalogView(syntheticCatalog(4));
    expect(errorsOf(validatePlan(gallery, briefFor(gallery), big))).toEqual([]);
    expect(errorsOf(validatePlan(cartoon, briefFor(cartoon), big))).toEqual([]);
  });

  it('agrees with the contracts: all three goldens are valid there too', () => {
    expect(validateStoryboard(golden, view).ok).toBe(true);
    expect(validateStoryboard(gallery, view).ok).toBe(true);
    expect(validateStoryboard(cartoon, view).diags).toEqual([]);
  });

  it('never reports an error twice: every finding is distinct', () => {
    const diags = validatePlan(golden, briefFor(golden), view);
    const keys = diags.map((d) => `${d.code}|${d.scene}|${d.path}|${d.msg}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('the contracts layers pass through with a scene and a path', () => {
  it('maps refs to scene-relative paths', () => {
    const sb = fresh(gallery);
    sb.scenes[1]!.shots[0]!.layout.template = 'tpl.nonexistent';
    sb.scenes[2]!.bg = 'bg.nowhere';
    sb.scenes[3]!.shots[0]!.beats[0]!.at = 'a7';
    sb.scenes[4]!.shots[0]!.lines[0]!.speaker = 'ghost';
    const diags = validatePlan(sb, briefFor(gallery), view);
    expect(diags.find((d) => d.code === 'L2_UNKNOWN_ID' && d.msg.includes('tpl.nonexistent'))).toMatchObject({ scene: 's2', path: 'shots[0]', ref: 's2.1', level: 'error' });
    expect(diags.find((d) => d.code === 'L2_UNKNOWN_ID' && d.msg.includes('bg.nowhere'))).toMatchObject({ scene: 's3', ref: 's3' });
    expect(diags.find((d) => d.code === 'L4_BEAT_ANCHOR_MISSING')).toMatchObject({ scene: 's4', path: 'shots[0].beats[0]', ref: 's4.1.beats[0]' });
    expect(diags.find((d) => d.code === 'L5_UNKNOWN_SPEAKER')).toMatchObject({ scene: 's5', path: 'shots[0].lines[0]', ref: 's5.1.1' });
  });

  it('keeps whole-video contracts findings without a scene (cast, meta)', () => {
    const sb = fresh(gallery);
    sb.meta.palette = 'pal.neon';
    sb.cast[0]!.voice = 'voice.ghost';
    const diags = validatePlan(sb, briefFor(gallery), view);
    expect(diags.find((d) => d.ref === 'meta.palette')).toMatchObject({ code: 'L2_UNKNOWN_ID', path: 'meta.palette' });
    expect(diags.find((d) => d.ref === 'cast.narr')).toMatchObject({ code: 'L2_UNKNOWN_ID', path: 'cast.narr' });
    expect(diags.find((d) => d.ref === 'meta.palette')?.scene).toBeUndefined();
  });

  it('stops at an invalid storyboard and reports the schema problem where it is', () => {
    const sb = fresh(gallery);
    (sb.scenes[2]!.shots[0]!.lines[1] as { pause_after_ms: number }).pause_after_ms = 123;
    const diags = validatePlan(sb, briefFor(gallery), view);
    expect(diags).toHaveLength(1);
    expect(diags[0]).toMatchObject({ level: 'error', code: 'L1_SCHEMA', scene: 's3', path: 'shots[0].lines[1].pause_after_ms' });
    expect(validatePlan({ nonsense: true } as unknown as Storyboard, briefFor(gallery), view).map((d) => d.code)).toContain('L1_SCHEMA');
  });
});

describe('budgets (L5)', () => {
  it('the total number of words is held against the budget: ok within 8%, a warning to 12%, an error beyond', () => {
    const withWords = (words: number): Brief => ({ ...briefFor(gallery), budget: { ...briefFor(gallery).budget, words } });
    const level = (words: number) => find(validatePlan(gallery, withWords(words), view), 'L5_WORDS_TOTAL')?.level;
    expect([level(184), level(170), level(150)]).toEqual([undefined, 'warn', 'error']);
    expect(find(validatePlan(gallery, withWords(150), view), 'L5_WORDS_TOTAL')).toMatchObject({ level: 'error', msg: '184 spoken words, the budget is 150 (+22.7%): cut about 34 words' });
  });

  it('an uncalibrated brief for the same ask is far off for both goldens: the fixtures were written at three words per second', () => {
    const plain = parseAsk({ idea: gallery.meta.idea, ask: gallery.meta.ask });
    expect(plain.budget).toMatchObject({ wpm: 140, words: 158 });
    expect(find(validatePlan(gallery, plain, view), 'L5_WORDS_TOTAL')).toMatchObject({ level: 'error', msg: '184 spoken words, the budget is 158 (+16.5%): cut about 26 words' });
  });

  it('the number of scenes outside the brief range is a warning here (the script stage is where it is an error)', () => {
    const d = find(validatePlan(golden, briefFor(golden), goldenEraView), 'L5_SCENE_COUNT');
    expect(d).toMatchObject({ level: 'warn', msg: '6 scenes, but the brief asks for about 9 (7-11)' });
    expect(d?.path).toBeUndefined();
  });

  it('a scene over 45 words warns and a hook over 30 words warns', () => {
    const diags = validatePlan(golden, briefFor(golden), goldenEraView);
    expect(find(diags, 'L5_WORDS_SCENE', 's3')).toMatchObject({ level: 'warn', msg: '59 words is too long for one scene (max 45); move some of it to another scene' });
    expect(find(diags, 'L5_WORDS_HOOK', 's1')).toMatchObject({ level: 'warn', msg: 'the hook has 34 words (aim for at most 30)' });
  });

  it('a style that contradicts the ask is an error; a target that differs from the brief is a warning', () => {
    const sb = fresh(gallery);
    sb.meta.style = 'cartoon';
    sb.meta.target_seconds = 120;
    const asked = parseAsk({ idea: 'how planes stay up', ask: '80 seconds', style: 'explainer' }, { wpsByVoice: { v: 3 } });
    const diags = validatePlan(sb, asked, view);
    expect(find(diags, 'L5_STYLE_MISMATCH')).toMatchObject({ level: 'error', path: 'meta.style', allowed: ['explainer'] });
    expect(find(diags, 'L5_TARGET_MISMATCH')).toMatchObject({ level: 'warn', msg: 'meta.target_seconds is 120, the brief says 80' });
  });

  it('a scene with more than four shots is an error', () => {
    const sb = fresh(gallery);
    const shot = sb.scenes[3]!.shots[0]!;
    sb.scenes[3]!.shots = Array.from({ length: 5 }, (_, i) => ({ ...structuredClone(shot), id: `s4.${i + 1}`, lines: shot.lines.map((l, k) => ({ ...l, id: `s4.${i + 1}.${k + 1}` })) }));
    expect(find(validatePlan(sb, briefFor(gallery), view), 'L5_SHOT_COUNT')).toMatchObject({ level: 'error', scene: 's4', path: 'shots', msg: 'a scene has 1-4 shots, this one has 5' });
  });

  it('the first scene should be a hook, the last an outro or a recap', () => {
    const sb = fresh(gallery);
    sb.scenes[0]!.kind = 'explain';
    sb.scenes[6]!.kind = 'data';
    const diags = validatePlan(sb, briefFor(gallery), view).filter((d) => d.code === 'L5_SCENE_KIND');
    expect(diags.map((d) => [d.level, d.scene, d.path])).toEqual([
      ['warn', 's1', 'kind'],
      ['warn', 's7', 'kind'],
    ]);
  });
});

describe('variety (L6) across the whole video', () => {
  /** The gallery with the template of some scenes swapped for another one that fits their slots. */
  const withTemplates = (templates: Record<number, string>): Storyboard => {
    const sb = fresh(gallery);
    for (const [index, template] of Object.entries(templates)) {
      const shot = sb.scenes[Number(index)]!.shots[0]!;
      shot.layout = { template, slots: { quote: 'A short line.', attribution: 'Someone' } };
      shot.beats = [{ at: 'a1', sync: 'lead', act: 'reveal', target: 'quote' }];
    }
    return sb;
  };
  const diagsOf = (sb: Storyboard, v: CatalogView = view): PlannerDiag[] => validatePlan(sb, briefFor(gallery), v);

  it('the same template three times in a row raises L6_TEMPLATE_REPEAT on the second and the third scene', () => {
    const sb = withTemplates({ 3: 'tpl.quote', 4: 'tpl.quote', 5: 'tpl.quote' });
    // the quote layout above only fits tpl.quote; the generic three-in-a-row check does not care what the slots hold
    const repeats = diagsOf(sb).filter((d) => d.code === 'L6_TEMPLATE_REPEAT');
    expect(repeats.map((d) => [d.level, d.scene, d.path, d.msg])).toEqual([
      ['error', 's5', 'shots[0].layout.template', 'tpl.quote twice in a row (s4.1 and s5.1); use a different template for one of them'],
      ['error', 's6', 'shots[0].layout.template', 'tpl.quote twice in a row (s5.1 and s6.1); use a different template for one of them'],
    ]);
  });

  it('a template reused sooner than avoidRepeatWithin is a warning', () => {
    const sb = withTemplates({ 3: 'tpl.quote', 5: 'tpl.quote' }); // quote asks for 3 scenes in between; here 1
    const spacing = diagsOf(sb).find((d) => d.code === 'L6_TEMPLATE_SPACING');
    expect(spacing).toMatchObject({ level: 'warn', scene: 's6' });
    expect(spacing?.msg).toBe('tpl.quote is used again 2 scenes after s4.1; its manifest asks for more than 3 in between');
  });

  it('a once-per-video template used again is a warning', () => {
    const sb = withTemplates({ 3: 'tpl.title' });
    expect(diagsOf(sb).find((d) => d.code === 'L6_TEMPLATE_SPACING')?.msg).toBe('tpl.title is meant to appear once per video (used in s1.1 and s4.1)');
  });

  it('the same background for more than two scenes in a row is a warning in a plan (only the script can fix it)', () => {
    const sb = fresh(gallery);
    sb.scenes[2]!.bg = sb.scenes[3]!.bg = sb.scenes[4]!.bg = 'bg.grid';
    const d = find(diagsOf(sb), 'L6_BG_RUN');
    expect(d).toMatchObject({ level: 'warn', scene: 's5', path: 'bg', msg: 'bg.grid is the background of 3 scenes in a row (at most 2); change it' });
  });

  it('fewer than three distinct backgrounds in a video of six scenes or more is a warning', () => {
    const sb = fresh(gallery);
    for (const scene of sb.scenes) scene.bg = scene.id === 's1' || scene.id === 's2' ? 'bg.paper' : 'bg.grid';
    sb.scenes[2]!.bg = 'bg.paper';
    sb.scenes[4]!.bg = 'bg.paper';
    expect(find(diagsOf(sb), 'L6_BG_VARIETY')).toMatchObject({ level: 'warn', msg: '2 distinct backgrounds in 7 scenes; use at least 3' });
    expect(find(diagsOf(sb, goldenEraView), 'L6_BG_VARIETY')).toBeUndefined(); // a two-background catalog cannot be asked for three
  });

  it('camera moves: more than two of the same moving move in a row warn, but only when the catalog has two moving moves', () => {
    const fade = catalog.manifests.find((m) => m.id === 'cam.drift') as AnyManifest;
    const two = catalogView({ ...catalog, manifests: [...catalog.manifests, { ...structuredClone(fade), id: 'cam.push' }] });
    const sb = fresh(gallery);
    for (const i of [1, 2, 3]) sb.scenes[i]!.shots[0]!.camera.move = 'cam.drift';
    expect(find(diagsOf(sb, two), 'L6_CAMERA_RUN')).toMatchObject({ level: 'warn', scene: 's4', path: 'shots[0].camera.move', msg: 'cam.drift is the camera move of 3 shots in a row (at most 2); vary it' });
    expect(find(diagsOf(sb, twoCameraView), 'L6_CAMERA_RUN')).toBeUndefined(); // a catalog with one moving move has nothing to vary with
  });

  it('camera moves: a video that never changes its move warns when the catalog offers more', () => {
    const sb = fresh(gallery);
    for (const scene of sb.scenes) scene.shots[0]!.camera.move = 'cam.hold';
    expect(find(diagsOf(sb), 'L6_CAMERA_VARIETY')).toMatchObject({ level: 'warn', msg: '1 distinct camera move in 7 shots; use at least 3' });
  });

  it('with one reusable template nothing is asked to vary (the catalog the explainer golden was written for)', () => {
    const diags = diagsOf(golden, goldenEraView);
    expect(codesOf(diags).filter((c) => c.startsWith('L6_'))).toEqual([]);
  });

  it('with a single moving camera move, a hold and one moving move are all a catalog can ask for', () => {
    expect(codesOf(diagsOf(gallery, twoCameraView)).filter((c) => c.startsWith('L6_CAMERA'))).toEqual([]);
  });
});

describe('cast and voice (L7) across the whole video', () => {
  it('an explainer with two narrators raises L7_NARRATOR_COUNT', () => {
    const sb = fresh(gallery);
    sb.cast.push({ id: 'second', name: 'Second', role: 'narrator', char: 'none', variant: 'default', voice: 'voice.narrator_m' });
    sb.scenes[1]!.shots[0]!.lines[0]!.speaker = 'second';
    expect(find(validatePlan(sb, briefFor(gallery), view), 'L7_NARRATOR_COUNT')).toMatchObject({ level: 'error', path: 'cast' });
  });

  it('a cast member who never speaks warns; two speakers on one voice error', () => {
    const sb = fresh(gallery);
    sb.cast.push({ id: 'ghost', name: 'Ghost', role: 'actor', char: 'none', variant: 'default', voice: 'voice.narrator_m' });
    expect(find(validatePlan(sb, briefFor(gallery), view), 'L7_CAST_UNUSED')).toMatchObject({ level: 'warn', path: 'cast[1]' });
    sb.cast[1]!.voice = 'voice.narrator_f';
    sb.scenes[1]!.shots[0]!.lines[0]!.speaker = 'ghost';
    expect(find(validatePlan({ ...sb, meta: { ...sb.meta, style: 'mixed' } }, parseAsk({ idea: gallery.meta.idea, ask: gallery.meta.ask }), view), 'L7_VOICE_SHARED')).toMatchObject({ level: 'error' });
  });

  it('does not repeat what the contracts already reported', () => {
    const sb = fresh(gallery);
    sb.cast[0]!.role = 'actor';
    const diags = validatePlan(sb, briefFor(gallery), view);
    expect(codesOf(diags).filter((c) => c === 'L5_NO_NARRATOR')).toHaveLength(1);
    const dup = fresh(gallery);
    dup.cast.push({ ...dup.cast[0]! });
    expect(codesOf(validatePlan(dup, briefFor(gallery), view)).filter((c) => c === 'L5_DUP_ID')).toHaveLength(1);
  });
});

describe('text hygiene (L8) across the whole video', () => {
  it('warns about addresses, emoji, markdown and unbalanced quotes in the lines, with the scene and the line path', () => {
    const sb = fresh(gallery);
    sb.scenes[1]!.shots[0]!.lines[0]!.text = 'Read more at www.example.org today.';
    sb.scenes[3]!.shots[0]!.lines[1]!.text = '{#a1}A rocket 🚀 and **bold** and "quotes.';
    const diags = validatePlan(sb, briefFor(gallery), view).filter((d) => d.code.startsWith('L8_'));
    expect(diags.map((d) => [d.level, d.code, d.scene, d.path])).toEqual([
      ['warn', 'L8_URL', 's2', 'shots[0].lines[0].text'],
      ['warn', 'L8_EMOJI', 's4', 'shots[0].lines[1].text'],
      ['warn', 'L8_MARKDOWN', 's4', 'shots[0].lines[1].text'],
      ['warn', 'L8_QUOTES', 's4', 'shots[0].lines[1].text'],
    ]);
  });

  it('checks the slides too (addresses, emoji, markdown) but not for spoken-only rules', () => {
    const sb = fresh(gallery);
    (sb.scenes[1]!.shots[0]!.layout.slots as Record<string, string>).label = 'see example.com';
    (sb.scenes[4]!.shots[0]!.layout.slots as Record<string, string>).kicker = 'Myth 🚫';
    const diags = validatePlan(sb, briefFor(gallery), view).filter((d) => d.code.startsWith('L8_'));
    expect(diags.map((d) => [d.code, d.scene, d.path])).toEqual([
      ['L8_URL', 's2', 'shots[0].layout.slots.label'],
      ['L8_EMOJI', 's5', 'shots[0].layout.slots.kicker'],
    ]);
  });
});

describe('talking heads', () => {
  // tpl.duet is a synthetic talking-head template (the real ones are exercised through the cartoon golden below)
  const duet = (sb: Storyboard): Storyboard => {
    sb.cast = [
      { id: 'narr', name: 'Narrator', role: 'narrator', char: 'none', variant: 'default', voice: 'voice.narrator_f' },
      { id: 'ben', name: 'Ben', role: 'actor', char: 'char.alex', variant: 'default', voice: 'voice.narrator_m' },
    ];
    return sb;
  };
  const chars = catalogView(syntheticCatalog(1));
  const stand = (who: string, slot: string): Record<string, string> => ({ who, slot, pose: 'pose.talk', expr: 'expr.neutral', facing: 'auto' });

  it('a speaker with a body who is not on stage raises L7_SPEAKER_OFF_STAGE; an actor twice raises L7_ACTOR_DUP', () => {
    const sb = duet(fresh(gallery));
    const shot = sb.scenes[1]!.shots[0]!;
    shot.layout = { template: 'tpl.duet', slots: { title: 'Talk', subtitle: 'Two friends' }, actors: [] };
    shot.beats = [{ at: 'a1', sync: 'lead', act: 'reveal', target: 'title' }];
    shot.lines[0]!.speaker = 'ben';
    const off = validatePlan(sb, briefFor(gallery), chars);
    expect(find(off, 'L7_SPEAKER_OFF_STAGE')).toMatchObject({ level: 'error', scene: 's2', path: 'shots[0].layout.actors', ref: 's2.1.layout.actors' });
    shot.layout.actors = [stand('ben', 'left'), stand('ben', 'right')];
    const dup = validatePlan(sb, briefFor(gallery), chars);
    expect(find(dup, 'L7_ACTOR_DUP')).toMatchObject({ level: 'error', scene: 's2', path: 'shots[0].layout.actors[1]', ref: 's2.1.layout.actors[1]' });
    expect(find(dup, 'L7_SPEAKER_OFF_STAGE')).toBeUndefined();
    shot.layout.actors = [stand('nobody', 'left')];
    expect(find(validatePlan(sb, briefFor(gallery), chars), 'L7_UNKNOWN_ACTOR')).toMatchObject({ path: 'shots[0].layout.actors[0]' });
  });

  it('the contracts\' stage findings are reported once, with the scene and a path to the actor or the beat', () => {
    const sb = fresh(cartoon);
    const shot = sb.scenes[1]!.shots[0]!;
    const actors = shot.layout.actors as Record<string, string>[];
    actors[0]!.pose = 'pose.moonwalk';
    actors[1]!.slot = 'left';
    (shot.beats[1] as { value: string }).value = 'expr.sad-ish';
    const diags = validatePlan(sb, briefFor(cartoon), view);
    const stage = diags.filter((d) => ['L2_UNKNOWN_ID', 'L3_ACTOR_SLOT', 'L4_BEAT_VALUE'].includes(d.code));
    expect(stage.map((d) => [d.code, d.scene, d.path])).toEqual([
      ['L2_UNKNOWN_ID', 's2', 'shots[0].layout.actors[0]'],
      ['L3_ACTOR_SLOT', 's2', 'shots[0].layout.actors[1]'],
      ['L4_BEAT_VALUE', 's2', 'shots[0].beats[1]'],
    ]);
    expect(new Set(diags.map((d) => `${d.code}|${d.scene}|${d.path}|${d.msg}`)).size).toBe(diags.length);
  });

  it('more than two talking-head shots in a row is an error on the third (three in a cartoon)', () => {
    const sb = duet(fresh(gallery));
    for (const i of [1, 2, 3]) {
      const shot = sb.scenes[i]!.shots[0]!;
      shot.layout = { template: 'tpl.duet', slots: { title: 'Talk', subtitle: '' }, actors: [stand('ben', 'left')] };
      shot.beats = [{ at: 'a1', sync: 'lead', act: 'reveal', target: 'title' }];
      shot.camera.focus = i % 2 === 0 ? 'full' : 'title'; // alternating focus lets the template repeat; the run limit still applies
      for (const line of shot.lines) line.speaker = 'ben';
    }
    const runs = validatePlan(sb, briefFor(gallery), chars).filter((d) => d.code === 'L6_TALKING_HEAD_RUN');
    expect(runs.map((d) => [d.level, d.scene])).toEqual([['error', 's4']]);
    expect(runs[0]?.msg).toBe('more than 2 talking-head shots in a row (at s4.1); cut to a data or list shot');
    const asCartoon = { ...sb, meta: { ...sb.meta, style: 'cartoon' as const } };
    expect(codesOf(validatePlan(asCartoon, parseAsk({ idea: gallery.meta.idea, ask: gallery.meta.ask, style: 'cartoon' }, { wpsByVoice: { v: 3 } }), chars))).not.toContain('L6_TALKING_HEAD_RUN');
  });
});
