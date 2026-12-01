import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { catalogView, defaultAssetsDir, loadCatalog } from '@ideareel/catalog';
import { describe, expect, it } from 'vitest';
import type { Shot, Storyboard } from '../src/index.ts';
import { flattenLayout } from '../src/index.ts';
import { hasErrors, validateStoryboard } from '../src/validate.ts';

const view = catalogView(loadCatalog());
const goldenPath = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', '..', 'fixtures', 'golden', 'explainer-90s', 'storyboard.json');
const golden = JSON.parse(readFileSync(goldenPath, 'utf8')) as Storyboard;

/** A fresh deep copy of the golden storyboard to mutate. */
const fresh = (): Storyboard => structuredClone(golden);
const shotOf = (sb: Storyboard, id: string): Shot => {
  for (const scene of sb.scenes) for (const shot of scene.shots) if (shot.id === id) return shot;
  throw new Error(`no shot ${id}`);
};
const slotsOf = (shot: Shot): Record<string, unknown> => shot.layout.slots as Record<string, unknown>;
const codes = (sb: unknown, v = view): string[] => validateStoryboard(sb, v).diags.map((d) => d.code);
const errorCodes = (sb: unknown, v = view): string[] =>
  validateStoryboard(sb, v)
    .diags.filter((d) => d.level === 'error')
    .map((d) => d.code);

describe('the golden explainer storyboard', () => {
  it('validates cleanly: no errors and no warnings', () => {
    const r = validateStoryboard(golden, view);
    expect(r.diags).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.storyboard?.scenes).toHaveLength(6);
  });

  it('narrates about 220-270 words, enough for roughly 85-95 seconds at a calm pace', () => {
    const words = golden.scenes.flatMap((s) => s.shots.flatMap((sh) => sh.lines.map((l) => l.text.replace(/\{#a\d\}/g, '').trim().split(/\s+/).length))).reduce((a, b) => a + b, 0);
    expect(words).toBeGreaterThan(220);
    expect(words).toBeLessThan(270);
  });
});

describe('L1 schema', () => {
  it('rejects structurally invalid input and returns no storyboard', () => {
    const bad = fresh();
    (bad.scenes[0]?.shots[0]?.lines[0] as { pause_after_ms: number }).pause_after_ms = 123;
    const r = validateStoryboard(bad, view);
    expect(r.storyboard).toBeNull();
    expect(r.ok).toBe(false);
    expect(r.diags[0]?.code).toBe('L1_SCHEMA');
    expect(codes('not an object')).toEqual(['L1_SCHEMA']);
  });
});

describe('L2 catalog references', () => {
  it('flags unknown templates, backgrounds, transitions, cameras, voices, characters, palettes, moods and icons', () => {
    const sb = fresh();
    shotOf(sb, 's2.1').layout.template = 'tpl.nonexistent';
    sb.scenes[1]!.bg = 'bg.nowhere';
    sb.scenes[2]!.transition_in = 'tr.teleport';
    shotOf(sb, 's3.1').camera.move = 'cam.rocket';
    sb.cast[0]!.voice = 'voice.ghost';
    sb.meta.palette = 'pal.neon';
    sb.meta.music_mood = 'furious';
    ((slotsOf(shotOf(sb, 's4.1')).items as { icon: string }[])[0] as { icon: string }).icon = 'icon.lucide.not_real';
    const r = validateStoryboard(sb, view);
    const msgs = r.diags.map((d) => d.msg).join('\n');
    for (const needle of ['tpl.nonexistent', 'bg.nowhere', 'tr.teleport', 'cam.rocket', 'voice.ghost', 'pal.neon', 'furious', 'icon.lucide.not_real']) expect(msgs).toContain(needle);
    expect(r.ok).toBe(false);
  });

  it('rejects a character that is not in the catalog, accepts the catalog\'s characters and checks the variant against them', () => {
    const sb = fresh();
    sb.cast[0]!.char = 'char.ghost';
    expect(errorCodes(sb)).toContain('L2_UNKNOWN_ID');
    sb.cast[0]!.char = 'char.juno';
    expect(errorCodes(sb)).toEqual([]);
    sb.cast[0]!.variant = 'shades';
    expect(errorCodes(sb)).toEqual([]);
    sb.cast[0]!.variant = 'cape';
    const bad = validateStoryboard(sb, view).diags.find((d) => d.code === 'L2_UNKNOWN_ID');
    expect(bad).toMatchObject({ level: 'error', ref: 'cast.narr', msg: 'unknown variant "cape" of char.juno (known: default, shades)' });
    sb.cast[0]!.char = 'none'; // a voice-only member has no look to check
    expect(errorCodes(sb)).toEqual([]);
  });

  it('allows at most two non-cut transition types per video', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ideareel-assets-'));
    cpSync(defaultAssetsDir(), dir, { recursive: true });
    const f = path.join(dir, 'transitions.yaml');
    writeFileSync(
      f,
      `${readFileSync(f, 'utf8')}  - id: tr.slide\n    tags: [slide]\n    description_for_llm: slide\n    frames: 12\n    presentation: slide\n  - id: tr.wipe\n    tags: [wipe]\n    description_for_llm: wipe\n    frames: 12\n    presentation: wipe\n`,
    );
    const v = catalogView(loadCatalog(dir));
    const sb = fresh();
    sb.scenes[2]!.transition_in = 'tr.slide';
    sb.scenes[3]!.transition_in = 'tr.wipe';
    expect(errorCodes(sb, v)).toContain('L2_TOO_MANY_TRANSITIONS');
  });

  it('warns when the first scene has a real transition', () => {
    const sb = fresh();
    sb.scenes[0]!.transition_in = 'tr.fade';
    const r = validateStoryboard(sb, view);
    expect(r.ok).toBe(true);
    expect(r.diags.map((d) => d.code)).toContain('L2_FIRST_TRANSITION');
  });
});

describe('L3 slot limits', () => {
  it('flags text that is too long, too few or too many items, missing required slots and unknown slots', () => {
    const sb = fresh();
    slotsOf(shotOf(sb, 's1.1')).title = 'x'.repeat(41);
    slotsOf(shotOf(sb, 's2.1')).items = [{ text: 'only one', icon: 'icon.lucide.landmark' }];
    slotsOf(shotOf(sb, 's3.1')).items = Array.from({ length: 6 }, (_, i) => ({ text: `item ${i}`, icon: 'icon.lucide.users' }));
    delete slotsOf(shotOf(sb, 's4.1')).title;
    slotsOf(shotOf(sb, 's5.1')).sparkles = 'many';
    const c = errorCodes(sb);
    expect(c).toContain('L3_SLOT_TOO_LONG');
    expect(c).toContain('L3_ITEMS_COUNT');
    expect(c).toContain('L3_LAYOUT');
    const msgs = validateStoryboard(sb, view).diags.map((d) => d.msg).join('\n');
    expect(msgs).toContain('required slot "title" is missing');
    expect(msgs).toContain('unknown slot "sparkles"');
  });

  it('flags an item that is too long and an item with no icon', () => {
    const sb = fresh();
    const items = slotsOf(shotOf(sb, 's2.1')).items as { text: string; icon?: string }[];
    items[0]!.text = 'y'.repeat(61);
    delete items[1]!.icon;
    const msgs = validateStoryboard(sb, view).diags.map((d) => d.msg).join('\n');
    expect(msgs).toContain('item1 has 61 chars (max 60)');
    expect(msgs).toContain('needs an "icon" id');
  });
});

describe('L4 anchors and beats', () => {
  it('flags beats whose anchor is not marked in the shot', () => {
    const sb = fresh();
    shotOf(sb, 's2.1').beats[0]!.at = 'a7';
    expect(errorCodes(sb)).toContain('L4_BEAT_ANCHOR_MISSING');
  });

  it('accepts the reserved start and end anchors without inline markers', () => {
    const sb = fresh();
    shotOf(sb, 's2.1').beats.push({ at: 'start', sync: 'on', act: 'sfx', ref: 'sfx.whoosh' }, { at: 'end', sync: 'on', act: 'sfx', ref: 'sfx.ding' });
    expect(errorCodes(sb)).toEqual([]);
  });

  it('flags malformed, duplicate and out-of-order markers', () => {
    const sb = fresh();
    shotOf(sb, 's2.1').lines[0]!.text = 'A bill starts when a {#a9}member of Congress sponsors it.';
    shotOf(sb, 's3.1').lines[1]!.text = 'They {#a2}hear from experts, {#a1}debate and {#a3}vote.';
    const msgs = validateStoryboard(sb, view).diags.filter((d) => d.code === 'L4_ANCHOR_SYNTAX').map((d) => d.msg).join('\n');
    expect(msgs).toContain('invalid anchor marker {#a9}');
    expect(msgs).toContain('reading order');
  });

  it('flags acts a template does not support and targets that are not legal in this shot', () => {
    const sb = fresh();
    const s1 = shotOf(sb, 's1.1');
    s1.beats.push({ at: 'a1', sync: 'on', act: 'pose', who: 'narr', value: 'point' });
    const s2 = shotOf(sb, 's2.1');
    s2.beats.push({ at: 'a1', sync: 'on', act: 'reveal', target: 'item5' }); // only 3 items exist in this shot
    const s6 = shotOf(sb, 's6.1');
    s6.beats.push({ at: 'a1', sync: 'on', act: 'reveal', target: 'title' }); // the outro has no title slot
    const c = errorCodes(sb);
    expect(c).toContain('L4_BEAT_ACT_UNSUPPORTED');
    expect(c.filter((x) => x === 'L4_BEAT_TARGET_ILLEGAL')).toHaveLength(2);
  });

  it('flags a bad emphasize style, an unknown sfx and a bad camera focus', () => {
    const sb = fresh();
    const s = shotOf(sb, 's2.1');
    s.beats.push({ at: 'a1', sync: 'on', act: 'emphasize', target: 'item1', style: 'explode' as 'pulse' });
    s.beats.push({ at: 'a2', sync: 'on', act: 'sfx', ref: 'sfx.kaboom' });
    s.camera.focus = 'item9';
    const c = errorCodes(sb);
    expect(c).toContain('L4_BEAT_VALUE');
    expect(c).toContain('L2_UNKNOWN_ID');
    expect(c).toContain('L4_BEAT_TARGET_ILLEGAL');
  });

  it('warns about shots with narration but no beat tied to a spoken word', () => {
    const sb = fresh();
    shotOf(sb, 's2.1').beats = [];
    const r = validateStoryboard(sb, view);
    expect(r.ok).toBe(true);
    expect(r.diags.map((d) => d.code)).toContain('L4_NO_WORD_BEAT');
  });
});

describe('L5 cast and ids', () => {
  it('flags unknown speakers, a missing narrator and duplicate cast ids', () => {
    const sb = fresh();
    shotOf(sb, 's2.1').lines[0]!.speaker = 'ghost';
    expect(errorCodes(sb)).toContain('L5_UNKNOWN_SPEAKER');

    const noNarrator = fresh();
    noNarrator.cast[0]!.role = 'actor';
    expect(errorCodes(noNarrator)).toContain('L5_NO_NARRATOR');

    const dup = fresh();
    dup.cast.push({ ...dup.cast[0]! });
    expect(errorCodes(dup)).toContain('L5_DUP_ID');
  });

  it('flags malformed, duplicate and mis-nested ids', () => {
    const sb = fresh();
    sb.scenes[1]!.id = 'scene-two';
    expect(errorCodes(sb)).toContain('L5_ID_FORMAT');

    const dup = fresh();
    dup.scenes[2]!.id = 's2';
    dup.scenes[2]!.shots[0]!.id = 's2.1';
    expect(errorCodes(dup)).toContain('L5_DUP_ID');

    const nested = fresh();
    shotOf(nested, 's3.1').lines[0]!.id = 's9.9.9';
    expect(errorCodes(nested)).toContain('L5_ID_FORMAT');
  });
});

describe('hasErrors', () => {
  it('ignores warnings', () => {
    expect(hasErrors([{ level: 'warn', code: 'x', msg: 'y' }])).toBe(false);
    expect(hasErrors([{ level: 'error', code: 'x', msg: 'y' }])).toBe(true);
  });
});

describe('flattenLayout', () => {
  const bullets = view.template('tpl.bullets');
  const title = view.template('tpl.title');
  const outro = view.template('tpl.outro');

  it('flattens items to item1..itemN with icons and lists every legal target', () => {
    const { flat, problems } = flattenLayout(shotOf(fresh(), 's2.1').layout, bullets);
    expect(problems).toEqual([]);
    expect(flat.text).toEqual({
      title: 'Where bills begin',
      item1: 'A member of Congress sponsors it',
      item2: 'Voters and groups pitch ideas',
      item3: 'It gets a number and a committee',
    });
    expect(flat.data).toEqual({ icons: { item1: 'icon.lucide.landmark', item2: 'icon.lucide.users', item3: 'icon.lucide.file_text' } });
    expect(flat.targets).toEqual(['title', 'item1', 'item2', 'item3']);
  });

  it('treats optional text slots as absent when omitted or empty, and still requires the others', () => {
    expect(flattenLayout({ template: 'tpl.title', slots: { title: 'Hi' } }, title).problems).toEqual([]);
    const empty = flattenLayout({ template: 'tpl.title', slots: { title: 'Hi', subtitle: '' } }, title);
    expect(empty.problems).toEqual([]);
    expect(empty.flat.targets).toEqual(['title']);
    expect(flattenLayout({ template: 'tpl.outro', slots: { sub: 'x' } }, outro).problems.join()).toContain('required slot "headline"');
  });

  it('reports wrong types without throwing', () => {
    const r = flattenLayout({ template: 'tpl.bullets', slots: { title: 5, items: 'nope' } }, bullets);
    expect(r.problems.join('\n')).toContain('slot "title" must be a string');
    expect(r.problems.join('\n')).toContain('slot "items" must be an array of items');
    expect(flattenLayout({ template: 'tpl.title', slots: 'nope' }, title).problems.join()).toContain('layout.slots must be an object');
  });
});
