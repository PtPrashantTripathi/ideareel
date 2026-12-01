import { catalogView, type AnyManifest, type CatalogView } from '@ideareel/catalog';
import { describe, expect, it } from 'vitest';
import { autofixScript, parseAsk, validateScript, type Brief, type PlannerDiag, type ScriptWire } from '../../src/core/index.ts';
import { briefFor, cartoon, catalog, codesOf, errorCodes, errorsOf, gallery, golden, restrictView, syntheticCatalog, view, wireOf } from './helpers.ts';

// validateScript: stage 1. Ids, cast, lines, the word budget and the planned variety, all rooted at "script".

const base = (): ScriptWire => wireOf(gallery).script;
const brief: Brief = briefFor(gallery);
const check = (script: ScriptWire, b: Brief = brief, v: CatalogView = view): PlannerDiag[] => validateScript(script, b, v);
const find = (diags: readonly PlannerDiag[], code: string, path?: string): PlannerDiag | undefined => diags.find((d) => d.code === code && (path === undefined || d.path === path));

describe('the gallery script', () => {
  it('has no errors, and its only finding is that it is a little under the word budget', () => {
    const diags = check(base());
    expect(errorsOf(diags)).toEqual([]);
    expect(diags.map((d) => [d.level, d.code, d.path])).toEqual([['warn', 'L5_WORDS_TOTAL', 'script']]);
    expect(diags[0]?.msg).toBe('184 spoken words, the budget is 203 (-9.4%); add about 19 words to land within 8%');
  });

  it('is not changed by autofix', () => {
    const { script, fixes } = autofixScript(base(), view);
    expect(fixes).toEqual([]);
    expect(script).toEqual(base());
  });
});

describe('ids and meta', () => {
  it('an unknown background raises L2_UNKNOWN_ID at the scene with the nearest ids', () => {
    const s = base();
    s.scenes[1]!.bg = 'bg.papr';
    const d = find(check(s), 'L2_UNKNOWN_ID');
    expect(d).toMatchObject({ level: 'error', path: 'script.scenes[1].bg', scene: 's2', ref: 's2', msg: 'unknown background "bg.papr"' });
    expect(d?.allowed?.[0]).toBe('bg.paper');
  });

  it('a wrong-case id raises L2_ID_CASE, which autofix repairs', () => {
    const s = base();
    s.scenes[1]!.bg = 'BG.Paper';
    s.scenes[2]!.lead_template = 'TPL.Bullets';
    s.palette = 'Pal.Paper';
    const diags = check(s);
    expect(diags.filter((d) => d.code === 'L2_ID_CASE').map((d) => d.path)).toEqual(['script.palette', 'script.scenes[1].bg', 'script.scenes[2].lead_template']);
    const out = autofixScript(s, view);
    expect(out.script).toEqual(base());
    expect(out.fixes).toHaveLength(3);
    expect(errorsOf(check(out.script))).toEqual([]);
    expect(autofixScript(out.script, view).fixes).toEqual([]);
  });

  it('an unknown voice, character, palette, mood, template or transition each raise L2_UNKNOWN_ID at their path', () => {
    const s = base();
    s.cast[0]!.voice = 'voice.ghost_zzz';
    s.cast[0]!.char = 'char.ghost_zzz';
    s.palette = 'pal.neon_zzzzz';
    s.music_mood = 'furious';
    s.scenes[0]!.lead_template = 'tpl.nothing_here';
    s.scenes[1]!.transition_in = 'tr.teleport';
    const paths = check(s)
      .filter((d) => d.code === 'L2_UNKNOWN_ID')
      .map((d) => d.path);
    expect(paths).toEqual(['script.palette', 'script.music_mood', 'script.scenes[0].lead_template', 'script.scenes[1].transition_in', 'script.cast[0].voice', 'script.cast[0].char']);
  });

  it('an empty title is an error, an empty logline or takeaway a warning, a long visual_idea a warning', () => {
    const s = base();
    s.title = ' ';
    s.logline = '';
    s.scenes[2]!.takeaway = '';
    s.scenes[3]!.visual_idea = 'v'.repeat(161);
    const diags = check(s);
    expect(diags.filter((d) => d.code === 'L5_EMPTY_FIELD').map((d) => [d.level, d.path])).toEqual([
      ['error', 'script.title'],
      ['warn', 'script.logline'],
      ['warn', 'script.scenes[2].takeaway'],
    ]);
    expect(find(diags, 'L5_VISUAL_IDEA_LONG')).toMatchObject({ level: 'warn', path: 'script.scenes[3].visual_idea' });
  });

  it('the first scene should be a hook and the last an outro or recap (warnings)', () => {
    const s = base();
    s.scenes[0]!.kind = 'explain';
    s.scenes.at(-1)!.kind = 'story';
    expect(check(s).filter((d) => d.code === 'L5_SCENE_KIND').map((d) => [d.level, d.path])).toEqual([
      ['warn', 'script.scenes[0].kind'],
      ['warn', 'script.scenes[6].kind'],
    ]);
  });

  it('the first scene with a real transition warns (L2_FIRST_TRANSITION)', () => {
    const s = base();
    s.scenes[0]!.transition_in = 'tr.fade';
    expect(find(check(s), 'L2_FIRST_TRANSITION')).toMatchObject({ level: 'warn', path: 'script.scenes[0].transition_in', allowed: ['tr.cut'] });
  });

  it('more than two kinds of transition besides tr.cut raise L2_TOO_MANY_TRANSITIONS', () => {
    const fade = catalog.manifests.find((m) => m.id === 'tr.fade') as AnyManifest;
    const wide = catalogView({ ...catalog, manifests: [...catalog.manifests, { ...structuredClone(fade), id: 'tr.slide' }, { ...structuredClone(fade), id: 'tr.wipe' }] });
    const s = base();
    s.scenes[1]!.transition_in = 'tr.fade';
    s.scenes[2]!.transition_in = 'tr.slide';
    s.scenes[3]!.transition_in = 'tr.wipe';
    const d = find(check(s, brief, wide), 'L2_TOO_MANY_TRANSITIONS');
    expect(d).toMatchObject({ level: 'error', path: 'script.scenes' });
    expect(d?.msg).toBe('at most 2 transition types besides tr.cut; found tr.fade, tr.slide, tr.wipe');
    expect(find(check(s), 'L2_TOO_MANY_TRANSITIONS')).toBeUndefined(); // the real catalog cannot even express three
  });

  it('a style that contradicts what the user asked for is an error; a style the user left open is not', () => {
    const asked = parseAsk({ idea: 'a skit about planes', ask: '80 seconds' }, { wpsByVoice: { v: 3 } });
    expect(find(check(base(), asked), 'L5_STYLE_MISMATCH')).toMatchObject({ level: 'error', path: 'script.style', allowed: ['cartoon'] });
    expect(find(check(base(), parseAsk({ idea: 'planes', ask: '80 seconds', style: 'mixed' })), 'L5_STYLE_MISMATCH')?.msg).toContain('a flag');
    const open = parseAsk({ idea: 'the immune system' });
    expect(open.styleSource).toBe('default');
    const s = base();
    s.style = 'cartoon';
    expect(find(check(s, open), 'L5_STYLE_MISMATCH')).toBeUndefined();
  });
});

describe('lines', () => {
  it('a scene has two to four lines (L5_LINES_COUNT)', () => {
    const s = base();
    s.scenes[1]!.lines = s.scenes[1]!.lines.slice(0, 1);
    s.scenes[2]!.lines = [...s.scenes[2]!.lines, ...s.scenes[2]!.lines];
    expect(check(s).filter((d) => d.code === 'L5_LINES_COUNT').map((d) => [d.path, d.msg])).toEqual([
      ['script.scenes[1].lines', 'a scene has 2-4 lines, this one has 1'],
      ['script.scenes[2].lines', 'a scene has 2-4 lines, this one has 6'],
    ]);
  });

  it('an unknown speaker raises L5_UNKNOWN_SPEAKER; a wrong-case one raises L2_ID_CASE', () => {
    const s = base();
    s.scenes[1]!.lines[0]!.speaker = 'ghost';
    s.scenes[2]!.lines[0]!.speaker = 'NARR';
    const diags = check(s);
    expect(find(diags, 'L5_UNKNOWN_SPEAKER')).toMatchObject({ path: 'script.scenes[1].lines[0].speaker', allowed: ['narr'] });
    expect(find(diags, 'L2_ID_CASE')).toMatchObject({ path: 'script.scenes[2].lines[0].speaker', allowed: ['narr'] });
    expect(autofixScript(s, view).script.scenes[2]?.lines[0]?.speaker).toBe('narr');
  });

  it('script lines carry no markers (L4_SCRIPT_MARKER); autofix removes them', () => {
    const s = base();
    s.scenes[3]!.lines[0]!.text = 'A wing is shaped so that {#a1}air flows faster over its top surface.';
    expect(find(check(s), 'L4_SCRIPT_MARKER')).toMatchObject({ level: 'error', path: 'script.scenes[3].lines[0].text' });
    const out = autofixScript(s, view);
    expect(out.script.scenes[3]?.lines[0]?.text).toBe('A wing is shaped so that air flows faster over its top surface.');
    expect(out.fixes).toEqual(['1 script line cleaned (markers removed, whitespace collapsed)']);
    expect(codesOf(check(out.script))).not.toContain('L4_SCRIPT_MARKER');
  });

  it('pauses outside the list raise L5_PAUSE_VALUE; autofix moves them to the nearest allowed value', () => {
    const s = base();
    s.scenes[0]!.lines[0]!.pause_after_ms = 300 as 250;
    expect(find(check(s), 'L5_PAUSE_VALUE')).toMatchObject({ path: 'script.scenes[0].lines[0].pause_after_ms', allowed: ['0', '250', '500', '800', '1200'] });
    expect(autofixScript(s, view).script.scenes[0]?.lines[0]?.pause_after_ms).toBe(250);
  });

  it('sentences of more than 15 words warn, of more than 20 are errors', () => {
    const s = base();
    s.scenes[1]!.lines[0]!.text = `${Array.from({ length: 18 }, () => 'word').join(' ')}.`;
    s.scenes[2]!.lines[0]!.text = `${Array.from({ length: 22 }, () => 'word').join(' ')}.`;
    expect(check(s).filter((d) => d.code === 'L5_WORDS_SENTENCE').map((d) => [d.level, d.path])).toEqual([
      ['warn', 'script.scenes[1].lines[0].text'],
      ['error', 'script.scenes[2].lines[0].text'],
    ]);
  });

  it('flags text TTS cannot read, in the script as in staging', () => {
    const s = base();
    s.scenes[1]!.lines[0]!.text = 'Read more at www.example.org today.';
    s.scenes[2]!.lines[0]!.text = 'Fast, 🚀 and **bold**.';
    expect(check(s).filter((d) => d.code.startsWith('L8_')).map((d) => [d.code, d.path])).toEqual([
      ['L8_URL', 'script.scenes[1].lines[0].text'],
      ['L8_EMOJI', 'script.scenes[2].lines[0].text'],
      ['L8_MARKDOWN', 'script.scenes[2].lines[0].text'],
    ]);
  });
});

describe('the word budget', () => {
  const withBudget = (words: number): Brief => ({ ...brief, budget: { ...brief.budget, words } });

  it('is fine within 8%, a warning up to 12%, an error beyond', () => {
    const s = base(); // 184 words
    const level = (budget: number): string | undefined => check(s, withBudget(budget)).find((d) => d.code === 'L5_WORDS_TOTAL')?.level;
    const table: [number, string | undefined][] = [
      [184, undefined],
      [175, undefined], // +5.1%
      [190, undefined], // -3.2%
      [200, undefined], // -8.0%: exactly on the edge is not over it
      [170, 'warn'], // +8.2%
      [165, 'warn'], // +11.5%
      [205, 'warn'], // -10.2%
      [209, 'warn'], // -12.0%
      [210, 'error'], // -12.4%
      [160, 'error'], // +15.0%
    ];
    for (const [budget, expected] of table) expect([budget, level(budget)]).toEqual([budget, expected]);
  });

  it('says how many words to cut or add', () => {
    expect(find(check(base(), withBudget(150)), 'L5_WORDS_TOTAL')?.msg).toBe('184 spoken words, the budget is 150 (+22.7%): cut about 34 words');
    expect(find(check(base(), withBudget(230)), 'L5_WORDS_TOTAL')?.msg).toBe('184 spoken words, the budget is 230 (-20.0%): add about 46 words');
  });

  it('the number of scenes must be within two of the brief', () => {
    const s = base(); // 7 scenes; the brief asks for 8
    expect(find(check(s), 'L5_SCENE_COUNT')).toBeUndefined();
    s.scenes = s.scenes.slice(0, 5);
    expect(find(check(s), 'L5_SCENE_COUNT')).toMatchObject({ level: 'error', path: 'script.scenes', msg: '5 scenes, but the brief asks for about 8 (6-10)' });
  });

  it('a scene under 12 words warns; over 45 words is an error; a hook over 30 warns', () => {
    const s = base();
    s.scenes[3]!.lines = [{ ...s.scenes[3]!.lines[0]!, text: 'Short.' }, { ...s.scenes[3]!.lines[1]!, text: 'Shorter.' }, { ...s.scenes[3]!.lines[2]!, text: 'Tiny.' }];
    s.scenes[4]!.lines = Array.from({ length: 4 }, (_, i) => ({ ...s.scenes[4]!.lines[0]!, text: `${Array.from({ length: 13 }, (_, j) => `w${i}${j}`).join(' ')}.` }));
    s.scenes[0]!.lines = [{ ...s.scenes[0]!.lines[0]!, text: `${Array.from({ length: 12 }, () => 'hook').join(' ')}.` }, { ...s.scenes[0]!.lines[1]!, text: `${Array.from({ length: 12 }, () => 'more').join(' ')}.` }, { ...s.scenes[0]!.lines[1]!, text: `${Array.from({ length: 9 }, () => 'end').join(' ')}.` }];
    const diags = check(s);
    expect(diags.filter((d) => d.code === 'L5_WORDS_SCENE').map((d) => [d.level, d.scene])).toEqual([
      ['warn', 's4'],
      ['error', 's5'],
    ]);
    expect(find(diags, 'L5_WORDS_HOOK')).toMatchObject({ level: 'warn', scene: 's1', msg: 'the hook has 33 words (aim for at most 30)' });
  });

  it('a scene far from its word_target warns', () => {
    const s = base();
    s.scenes[1]!.word_target = 60; // it has 31 words
    s.scenes[2]!.word_target = 33; // it has 35: fine
    const hits = check(s).filter((d) => d.code === 'L5_WORD_TARGET');
    expect(hits.map((d) => [d.level, d.scene])).toEqual([['warn', 's2']]);
    expect(hits[0]?.msg).toBe('31 words against a word_target of 60 (-48.3%)');
  });
});

describe('cast and voice (L7)', () => {
  const narrator = (id: string, voice: string, extra: Partial<ScriptWire['cast'][number]> = {}): ScriptWire['cast'][number] => ({ id, name: id, role: 'narrator', char: 'none', variant: 'default', voice, ...extra });

  it('an explainer has exactly one narrator', () => {
    const s = base();
    s.cast.push(narrator('second', 'voice.narrator_m'));
    s.scenes[1]!.lines[0]!.speaker = 'second';
    expect(find(check(s), 'L7_NARRATOR_COUNT')).toMatchObject({ level: 'error', path: 'script.cast', msg: 'an explainer has exactly one narrator, the cast has 2' });
    const none = base();
    none.cast[0]!.role = 'actor';
    expect(find(check(none), 'L5_NO_NARRATOR')).toMatchObject({ level: 'error', path: 'script.cast' });
    expect(find(check(none), 'L7_NARRATOR_COUNT')).toBeUndefined();
  });

  it('a mixed video may have more than one narrator', () => {
    const s = base();
    s.style = 'mixed';
    s.cast.push(narrator('second', 'voice.narrator_m'));
    s.scenes[1]!.lines[0]!.speaker = 'second';
    expect(find(check(s, parseAsk({ idea: 'planes', ask: '80 seconds' })), 'L7_NARRATOR_COUNT')).toBeUndefined();
  });

  it('cast ids are [a-z][a-z0-9_]{0,11} and unique (L7_CAST_ID, L5_DUP_ID)', () => {
    const s = base();
    s.cast = [narrator('Narrator_One', 'voice.narrator_f'), narrator('narr', 'voice.narrator_m'), narrator('narr', 'voice.narrator_m'), narrator('averyveryverylongid', 'voice.narrator_m'), narrator('1st', 'voice.narrator_m')];
    const diags = check(s);
    expect(diags.filter((d) => d.code === 'L7_CAST_ID').map((d) => d.path)).toEqual(['script.cast[0].id', 'script.cast[3].id', 'script.cast[4].id']);
    expect(find(diags, 'L5_DUP_ID')).toMatchObject({ path: 'script.cast[2].id' });
  });

  it('two speakers on one voice raise L7_VOICE_SHARED while the catalog still has a free voice', () => {
    const s = base();
    s.cast.push(narrator('guest', 'voice.narrator_f', { role: 'actor' }));
    s.scenes[1]!.lines[0]!.speaker = 'guest';
    expect(find(check(s, parseAsk({ idea: 'planes', style: 'mixed', ask: '80 seconds' })), 'L7_VOICE_SHARED')).toMatchObject({ level: 'error', path: 'script.cast', allowed: view.ids('voice') });
    s.cast[1]!.voice = 'voice.narrator_m';
    expect(find(check(s, parseAsk({ idea: 'planes', style: 'mixed', ask: '80 seconds' })), 'L7_VOICE_SHARED')).toBeUndefined();
  });

  it('never asks for more distinct voices than the catalog has', () => {
    const s = base();
    s.style = 'mixed';
    // one more speaker than the catalog has voices: every voice is in use, nothing better is possible
    const voices = view.ids('voice');
    const speakers = [...voices, voices[0] as string].map((voice, i) => narrator(`x${i}`, voice, { role: 'actor' }));
    s.cast = [s.cast[0]!, ...speakers];
    expect(find(check(s, parseAsk({ idea: 'planes', style: 'mixed' })), 'L7_VOICE_SHARED')).toBeUndefined();
  });

  it('a cast member who never speaks is a warning', () => {
    const s = base();
    s.cast.push(narrator('extra', 'voice.narrator_m', { role: 'actor' }));
    expect(find(check(s), 'L7_CAST_UNUSED')).toMatchObject({ level: 'warn', path: 'script.cast[1]' });
  });

  it('a cartoon needs two actors with a character, but only when the catalog has characters', () => {
    const cartoon = parseAsk({ idea: 'a skit about planes', ask: '80 seconds' });
    const noChars = restrictView(view, (_id, kind) => kind !== 'character');
    const s = base();
    s.style = 'cartoon';
    expect(find(check(s, cartoon, noChars), 'L7_CARTOON_CAST')).toBeUndefined(); // nothing could satisfy it
    expect(find(check(s, cartoon), 'L7_CARTOON_CAST')).toMatchObject({ level: 'error', path: 'script.cast', msg: 'a cartoon needs at least two actors with a character, the cast has 0' });
    s.cast.push(narrator('ben', 'voice.narrator_m', { role: 'actor', char: 'char.alex' }), narrator('zed', 'voice.deep_m', { role: 'actor', char: 'char.sam' }));
    s.scenes[1]!.lines[0]!.speaker = 'ben';
    s.scenes[2]!.lines[0]!.speaker = 'zed';
    expect(find(check(s, cartoon), 'L7_CARTOON_CAST')).toBeUndefined();
    s.cast[2]!.char = 'none'; // an actor without a character does not count
    expect(find(check(s, cartoon), 'L7_CARTOON_CAST')).toMatchObject({ msg: 'a cartoon needs at least two actors with a character, the cast has 1' });
  });

  it('a variant must exist on the cast member\'s character; a voice-only member has none to check', () => {
    const s = base();
    s.cast.push(narrator('ben', 'voice.narrator_m', { role: 'actor', char: 'char.alex', variant: 'shades' }), narrator('zed', 'voice.deep_m', { role: 'actor', char: 'char.sam', variant: 'cape' }));
    s.scenes[1]!.lines[0]!.speaker = 'ben';
    s.scenes[2]!.lines[0]!.speaker = 'zed';
    const hits = check(s).filter((d) => d.path?.endsWith('.variant'));
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ level: 'error', code: 'L2_UNKNOWN_ID', path: 'script.cast[2].variant', msg: 'unknown variant "cape" of char.sam', allowed: ['bare', 'default'] });
  });

  it('the cartoon golden script is clean: two distinct voices, a variant each, a narrator for the title and the outro', () => {
    const cartoonBrief = briefFor(cartoon);
    const diags = check(wireOf(cartoon).script, cartoonBrief);
    expect(diags.map((d) => [d.level, d.code, d.path])).toEqual([]);
  });
});

describe('planned variety (L6)', () => {
  it('the same lead template in consecutive scenes is an error on the later scene', () => {
    const s = base();
    s.scenes[3]!.lead_template = 'tpl.bullets'; // scene 3 is bullets already
    const d = find(check(s), 'L6_TEMPLATE_REPEAT');
    expect(d).toMatchObject({ level: 'error', path: 'script.scenes[3].lead_template', scene: 's4', msg: 'tpl.bullets twice in a row (s3 and s4); use a different template for one of them' });
    expect(d?.allowed).not.toContain('tpl.title');
    expect(d?.allowed).not.toContain('tpl.bullets');
  });

  it('a template reused sooner than its manifest allows is a warning on the later scene', () => {
    const s = base(); // big_number in scenes 2 and 6: fine. Pull the second one closer.
    s.scenes[3]!.lead_template = 'tpl.big_number';
    const d = find(check(s), 'L6_TEMPLATE_SPACING');
    expect(d).toMatchObject({ level: 'warn', path: 'script.scenes[3].lead_template' });
    expect(d?.msg).toContain('tpl.big_number is used again 2 scenes after s2');
  });

  it('a once-per-video template used twice is a warning', () => {
    const s = base();
    s.scenes[3]!.lead_template = 'tpl.title';
    expect(find(check(s), 'L6_TEMPLATE_SPACING')?.msg).toContain('tpl.title is meant to appear once per video');
  });

  it('a template that takes more than its share of the scenes is a warning', () => {
    const s = base();
    for (const i of [1, 3, 5]) s.scenes[i]!.lead_template = 'tpl.big_number';
    s.scenes[2]!.lead_template = 'tpl.bullets';
    s.scenes[4]!.lead_template = 'tpl.callout';
    expect(find(check(s), 'L6_TEMPLATE_SHARE')).toMatchObject({ level: 'warn', path: 'script.scenes[5].lead_template' });
    expect(find(check(s), 'L6_TEMPLATE_SHARE')?.msg).toBe('tpl.big_number takes 3 of 5 shots (at most 2); vary the templates');
  });

  it('the same background for more than two scenes in a row is an error on the third', () => {
    const s = base();
    s.scenes[1]!.bg = s.scenes[2]!.bg = s.scenes[3]!.bg = 'bg.grid';
    expect(find(check(s), 'L6_BG_RUN')).toMatchObject({ level: 'error', path: 'script.scenes[3].bg', scene: 's4', msg: 'bg.grid is the background of 3 scenes in a row (at most 2); change it' });
  });

  it('a video of six scenes or more uses at least min(3, backgrounds in the catalog) backgrounds', () => {
    const s = base();
    for (const scene of s.scenes) scene.bg = scene.bg === 'bg.paper' ? 'bg.paper' : 'bg.grid';
    s.scenes[1]!.bg = 'bg.paper';
    const diag = find(check(s), 'L6_BG_VARIETY');
    expect(diag).toMatchObject({ level: 'error', path: 'script.scenes' });
    expect(diag?.msg).toMatch(/^2 distinct backgrounds in 7 scenes; use at least 3$/);
    // a catalog with only two backgrounds can only be asked for two
    const two = catalogView({ ...catalog, manifests: catalog.manifests.filter((m) => m.kind !== 'background' || m.id === 'bg.paper' || m.id === 'bg.grid') });
    expect(find(check(s, brief, two), 'L6_BG_VARIETY')).toBeUndefined();
    // and a catalog with one background cannot be asked for variety at all
    const one = catalogView({ ...catalog, manifests: catalog.manifests.filter((m) => m.kind !== 'background' || m.id === 'bg.paper') });
    const flat = base();
    for (const scene of flat.scenes) scene.bg = 'bg.paper';
    expect(codesOf(check(flat, brief, one)).filter((c) => c.startsWith('L6_BG'))).toEqual([]);
  });

  it('scales the rules to the catalog: with one reusable template nothing can be asked to vary', () => {
    const lone = catalogView({ ...catalog, manifests: catalog.manifests.filter((m) => m.kind !== 'template' || ['tpl.bullets', 'tpl.title', 'tpl.outro'].includes(m.id)) });
    const s = base();
    for (const scene of s.scenes.slice(1, -1)) scene.lead_template = 'tpl.bullets';
    expect(codesOf(check(s, brief, lone)).filter((c) => c.startsWith('L6_TEMPLATE'))).toEqual([]);
    expect(codesOf(check(s)).filter((c) => c.startsWith('L6_TEMPLATE'))).toContain('L6_TEMPLATE_REPEAT'); // the real catalog has four reusable templates
  });

  it('the explainer golden script fails the variety rules of the real catalog (four bullets scenes in a row)', () => {
    const diags = validateScript(wireOf(golden).script, briefFor(golden), view);
    expect(diags.filter((d) => d.code === 'L6_TEMPLATE_REPEAT').map((d) => d.scene)).toEqual(['s3', 's4', 's5']);
  });
});

describe('autofix of a script', () => {
  it('snaps near-miss ids, lower-cases cast ids, moves pauses, and reports each change', () => {
    const s = base();
    s.scenes[1]!.bg = 'bg.papr';
    s.scenes[2]!.transition_in = 'tr.fad';
    s.cast[0]!.id = 'Narr';
    for (const scene of s.scenes) for (const line of scene.lines) line.speaker = 'NARR';
    s.scenes[0]!.lines[0]!.pause_after_ms = 100 as 0;
    const out = autofixScript(s, view);
    expect(out.script.scenes[1]?.bg).toBe('bg.paper');
    expect(out.script.scenes[2]?.transition_in).toBe('tr.fade');
    expect(out.script.cast[0]?.id).toBe('narr');
    expect(out.script.scenes[0]?.lines[0]?.speaker).toBe('narr');
    expect(out.script.scenes[0]?.lines[0]?.pause_after_ms).toBe(0);
    expect(out.fixes).toEqual(expect.arrayContaining(['scenes[1].bg: "bg.papr" -> "bg.paper" (nearest catalog id)']));
    expect(errorCodes(check(out.script))).toEqual([]);
    const again = autofixScript(out.script, view);
    expect(again.fixes).toEqual([]);
    expect(again.script).toEqual(out.script);
  });

  it('leaves an id with no unique near neighbour alone', () => {
    const s = base();
    s.scenes[1]!.bg = 'bg.whiteboa'; // one edit from whiteboard
    s.scenes[2]!.bg = 'bg.pap';
    const out = autofixScript(s, view);
    expect(out.script.scenes[1]?.bg).toBe('bg.whiteboard');
    expect(out.script.scenes[2]?.bg).toBe('bg.paper'); // three edits would be too many, but bg.pap is two from bg.paper and far from the others
    s.scenes[3]!.bg = 'bg.x';
    expect(autofixScript(s, view).script.scenes[3]?.bg).toBe('bg.x');
  });

  it('collapses whitespace in script lines and never touches the wording', () => {
    const s = base();
    s.scenes[1]!.lines[0]!.text = '  A modern   airliner cruises   at about nine hundred kilometers per hour.  ';
    const out = autofixScript(s, view);
    expect(out.script.scenes[1]?.lines[0]?.text).toBe('A modern airliner cruises at about nine hundred kilometers per hour.');
  });

  it('does not mutate its input', () => {
    const s = base();
    s.scenes[1]!.bg = 'BG.PAPER';
    const snapshot = structuredClone(s);
    autofixScript(s, view);
    expect(s).toEqual(snapshot);
  });
});

describe('robustness', () => {
  it('reports findings in a stable order and never throws on odd values', () => {
    const s = base();
    s.scenes[0]!.lines = [];
    s.cast = [];
    expect(JSON.stringify(check(s))).toBe(JSON.stringify(check(s)));
    expect(() => check({ ...s, scenes: [] })).not.toThrow();
  });

  it('a synthetic catalog 4x the size accepts the same script', () => {
    const big = catalogView(syntheticCatalog(4));
    expect(errorsOf(check(base(), brief, big))).toEqual([]);
  });
});
