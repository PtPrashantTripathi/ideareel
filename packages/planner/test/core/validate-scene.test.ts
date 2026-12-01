import { catalogView } from '@ideareel/catalog';
import { describe, expect, it } from 'vitest';
import { FINDING_CODES, type PlannerDiag, type SceneBodyWire, type SceneContext } from '../../src/core/index.ts';
import { baseBody, cast, contractCodes, ctxFor, fixed, validate } from './scene-fixtures.ts';
import { codesOf, errorCodes, errorsOf, syntheticCatalog, view } from './helpers.ts';

// validateSceneBody: one staged scene, before ids exist. Every mutation must raise its own code at its own path, the same
// code the contracts' validator raises for the same problem after assembly, and autofix must repair what it can, once.

const clone = (body: SceneBodyWire): SceneBodyWire => structuredClone(body);
const find = (diags: readonly PlannerDiag[], code: string): PlannerDiag | undefined => diags.find((d) => d.code === code);

describe('the clean base scene', () => {
  it('has no findings at all', () => {
    expect(validate(baseBody())).toEqual([]);
    expect(contractCodes(baseBody())).toEqual([]);
  });

  it('is accepted by autofix without a single change', () => {
    const { body, fixes } = fixed(baseBody());
    expect(fixes).toEqual([]);
    expect(body).toEqual(baseBody());
  });
});

describe('mutation: flip the case of an id', () => {
  const flips: [string, (b: SceneBodyWire) => void, string][] = [
    ['the template', (b) => (b.shots[0]!.layout.template = 'TPL.Bullets'), 'shots[0].layout.template'],
    ['the template with spaces', (b) => (b.shots[0]!.layout.template = ' tpl.bullets '), 'shots[0].layout.template'],
    ['an icon', (b) => ((b.shots[0]!.layout.slots!.items as { icon: string }[])[1]!.icon = 'Icon.Lucide.Scale'), 'shots[0].layout.slots.items[1].icon'],
    ['the camera move', (b) => (b.shots[0]!.camera.move = 'CAM.DRIFT'), 'shots[0].camera.move'],
    ['a speaker', (b) => (b.shots[0]!.lines[0]!.speaker = 'NARR'), 'shots[0].lines[0].speaker'],
    ['an anchor', (b) => (b.shots[0]!.beats[0]!.at = 'A1' as 'a1'), 'shots[0].beats[0].at'],
    ['a beat target', (b) => ((b.shots[0]!.beats[1] as { target: string }).target = 'Item2'), 'shots[0].beats[1].target'],
    ['the camera focus', (b) => ((b.shots[0]!.camera.focus = 'TITLE'), undefined), 'shots[0].camera.focus'],
  ];

  it.each(flips)('%s raises L2_ID_CASE at its path, and autofix repairs it', (_name, mutate, path) => {
    const body = baseBody();
    mutate(body);
    const diags = validate(body);
    const hit = diags.find((d) => d.code === 'L2_ID_CASE');
    expect(hit, JSON.stringify(diags)).toBeDefined();
    expect(hit?.level).toBe('error');
    expect(hit?.path).toBe(path);
    expect(hit?.scene).toBe('s3');
    expect(hit?.allowed).toHaveLength(1);
    // autofix: gone, and a second run changes nothing
    const first = fixed(body);
    expect(first.fixes.length).toBeGreaterThan(0);
    expect(errorsOf(validate(first.body))).toEqual([]);
    const second = fixed(first.body);
    expect(second.fixes).toEqual([]);
    expect(second.body).toEqual(first.body);
  });

  it('keeps reporting the other problems of a shot whose template id has the wrong case', () => {
    const body = baseBody();
    body.shots[0]!.layout.template = 'TPL.Bullets';
    (body.shots[0]!.layout.slots!.title as string) = 'x'.repeat(41);
    expect(codesOf(validate(body))).toEqual(expect.arrayContaining(['L2_ID_CASE', 'L3_SLOT_TOO_LONG']));
  });
});

describe('mutation: markers', () => {
  it('a duplicated marker raises L4_ANCHOR_SYNTAX (and the contracts agree)', () => {
    const body = baseBody();
    body.shots[0]!.lines[1]!.text = '{#a1}Lift pulls it up, {#a1}weight pulls it down, and {#a3}thrust pushes it forward.';
    const diag = find(validate(body), 'L4_ANCHOR_SYNTAX');
    expect(diag).toMatchObject({ level: 'error', path: 'shots[0].lines[1].text' });
    expect(diag?.msg).toContain('duplicate anchor {#a1}');
    expect(contractCodes(body)).toContain('L4_ANCHOR_SYNTAX');
  });

  it('a marker used on two lines of one shot raises it at the shot', () => {
    const body = baseBody();
    body.shots[0]!.lines[0]!.text = '{#a1}Every plane fights four forces.';
    const diag = validate(body).find((d) => d.code === 'L4_ANCHOR_SYNTAX' && d.path === 'shots[0].lines');
    expect(diag?.msg).toContain('anchor a1 used more than once in the shot');
  });

  it('a deleted marker leaves its beat anchored to nothing: L4_BEAT_ANCHOR_MISSING with the markers that do exist', () => {
    const body = baseBody();
    body.shots[0]!.lines[1]!.text = '{#a1}Lift pulls it up, weight pulls it down, and {#a3}thrust pushes it forward.';
    const diag = find(validate(body), 'L4_BEAT_ANCHOR_MISSING');
    expect(diag).toMatchObject({ level: 'error', path: 'shots[0].beats[1].at', allowed: ['a1', 'a3', 'start', 'end'] });
    expect(diag?.msg).toBe('beat anchors to "a2", which is not marked in this shot\'s lines');
    expect(contractCodes(body)).toContain('L4_BEAT_ANCHOR_MISSING');
  });

  it('a misplaced marker (out of reading order) raises L4_ANCHOR_SYNTAX', () => {
    const body = baseBody();
    body.shots[0]!.lines[1]!.text = '{#a2}Lift pulls it up, {#a1}weight pulls it down, and {#a3}thrust pushes it forward.';
    const diag = find(validate(body), 'L4_ANCHOR_SYNTAX');
    expect(diag?.msg).toContain('anchors must be in reading order');
    expect(contractCodes(body)).toContain('L4_ANCHOR_SYNTAX');
  });

  it('a marker glued into a word raises L4_ANCHOR_SYNTAX', () => {
    const body = baseBody();
    body.shots[0]!.lines[1]!.text = 'Lift pulls it up, weight{#a2} pulls it down, and {#a1}thrust{#a3} pushes it forward.';
    expect(find(validate(body), 'L4_ANCHOR_SYNTAX')?.msg).toContain('immediately before a word');
  });

  it('an invalid marker (a9) raises L4_ANCHOR_SYNTAX', () => {
    const body = baseBody();
    body.shots[0]!.lines[1]!.text = '{#a9}Lift pulls it up.';
    expect(find(validate(body), 'L4_ANCHOR_SYNTAX')?.msg).toContain('invalid anchor marker {#a9}');
  });

  it('a marker no beat uses is a warning that autofix removes', () => {
    const body = baseBody();
    body.shots[0]!.lines[1]!.text = '{#a1}Lift pulls it up, {#a2}weight pulls it down, and {#a3}thrust pushes it {#a4}forward.';
    const diags = validate(body);
    expect(diags.find((d) => d.code === 'L4_MARKER_UNUSED')).toMatchObject({ level: 'warn', path: 'shots[0].lines[1].text', msg: 'marker a4 is not used by any beat' });
    expect(errorsOf(diags)).toEqual([]);
    const { body: out, fixes } = fixed(body);
    expect(out.shots[0]?.lines[1]?.text).toBe('{#a1}Lift pulls it up, {#a2}weight pulls it down, and {#a3}thrust pushes it forward.');
    expect(fixes.join()).toContain('1 unused marker removed');
    expect(codesOf(validate(out))).not.toContain('L4_MARKER_UNUSED');
  });

  it('a line with no words raises L4_EMPTY_LINE', () => {
    const body = baseBody();
    body.shots[0]!.lines[0]!.text = '  ';
    expect(find(validate(body), 'L4_EMPTY_LINE')).toMatchObject({ level: 'error', path: 'shots[0].lines[0].text' });
  });
});

describe('mutation: beats', () => {
  it('an undefined anchor raises L4_BEAT_ANCHOR_MISSING (a7)', () => {
    const body = baseBody();
    body.shots[0]!.beats[2]!.at = 'a7';
    const diag = find(validate(body), 'L4_BEAT_ANCHOR_MISSING');
    expect(diag).toMatchObject({ path: 'shots[0].beats[2].at', allowed: ['a1', 'a2', 'a3', 'start', 'end'] });
    expect(diag?.msg).toContain('"a7"');
  });

  it('dropping every beat raises L4_BEATS_COUNT and nothing about word beats', () => {
    const body = baseBody();
    body.shots[0]!.beats = [];
    const diags = validate(body);
    expect(find(diags, 'L4_BEATS_COUNT')).toMatchObject({ level: 'error', path: 'shots[0].beats', msg: 'a shot needs 1-8 beats, got 0' });
    expect(codesOf(diags)).not.toContain('L4_NO_WORD_BEAT');
    expect(codesOf(diags)).toContain('L4_MARKER_UNUSED'); // the markers are now unused: autofix would strip them
  });

  it('more than eight beats raises L4_BEATS_COUNT', () => {
    const body = baseBody();
    body.shots[0]!.beats = Array.from({ length: 9 }, () => ({ at: 'a1' as const, sync: 'on' as const, act: 'sfx' as const, ref: 'sfx.pop' }));
    expect(find(validate(body), 'L4_BEATS_COUNT')?.msg).toBe('a shot needs 1-8 beats, got 9');
  });

  it('beats on start and end alone do not tie anything to a spoken word: L4_NO_WORD_BEAT', () => {
    const body = baseBody();
    body.shots[0]!.beats = [{ at: 'start', sync: 'on', act: 'sfx', ref: 'sfx.whoosh' }, { at: 'end', sync: 'on', act: 'sfx', ref: 'sfx.ding' }];
    const diags = validate(body);
    expect(find(diags, 'L4_NO_WORD_BEAT')).toMatchObject({ level: 'error', path: 'shots[0].beats' });
    expect(codesOf(diags)).not.toContain('L4_BEATS_COUNT');
  });

  it('a silent shot may have only start and end beats', () => {
    const body = baseBody();
    body.shots[0]!.lines = [];
    body.shots[0]!.beats = [{ at: 'start', sync: 'on', act: 'reveal', target: 'title' }];
    body.shots[0]!.hold_ms = 2000;
    const diags = validate(body, ctxFor(body, { script: { ...ctxFor(body).script, lines: [] } }));
    expect(errorsOf(diags)).toEqual([]);
  });

  it('fewer beats than one per eight words is a warning', () => {
    const body = baseBody();
    body.shots[0]!.lines = [{ speaker: 'narr', text: 'One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen {#a1}seventeen eighteen nineteen twenty.', pause_after_ms: 250 }];
    body.shots[0]!.beats = [{ at: 'a1', sync: 'lead', act: 'reveal', target: 'item1' }];
    const diag = find(validate(body), 'L4_BEAT_DENSITY');
    expect(diag).toMatchObject({ level: 'warn', path: 'shots[0].beats' });
    expect(diag?.msg).toBe('1 beats for 20 spoken words (about one per 8 words would be 2)');
    expect(errorsOf(validate(body))).toEqual([]);
  });

  it('an act the template does not support raises L4_BEAT_ACT_UNSUPPORTED (and the contracts agree)', () => {
    const body = baseBody();
    body.shots[0]!.beats[0] = { at: 'a1', sync: 'on', act: 'pose', who: 'narr', value: 'point' };
    const diag = find(validate(body), 'L4_BEAT_ACT_UNSUPPORTED');
    expect(diag).toMatchObject({ path: 'shots[0].beats[0].act', allowed: view.template('tpl.bullets').acts });
    expect(contractCodes(body)).toContain('L4_BEAT_ACT_UNSUPPORTED');
  });

  it('a target that does not exist in this shot raises L4_BEAT_TARGET_ILLEGAL with the legal ones (and the contracts agree)', () => {
    const body = baseBody();
    (body.shots[0]!.beats[2] as { target: string }).target = 'item5'; // the shot has three items
    const diag = find(validate(body), 'L4_BEAT_TARGET_ILLEGAL');
    expect(diag).toMatchObject({ path: 'shots[0].beats[2].target' });
    expect(diag?.allowed).toEqual(['item1', 'item2', 'item3', 'title']); // nearest first
    expect(contractCodes(body)).toContain('L4_BEAT_TARGET_ILLEGAL');
  });

  it('a camera focus that is not a target of the layout raises L4_BEAT_TARGET_ILLEGAL', () => {
    const body = baseBody();
    body.shots[0]!.camera.focus = 'item4';
    expect(find(validate(body), 'L4_BEAT_TARGET_ILLEGAL')).toMatchObject({ path: 'shots[0].camera.focus' });
    expect(contractCodes(body)).toContain('L4_BEAT_TARGET_ILLEGAL');
  });

  it('an emphasis style that does not exist raises L4_BEAT_VALUE with the styles', () => {
    const body = baseBody();
    body.shots[0]!.beats[0] = { at: 'a1', sync: 'on', act: 'emphasize', target: 'title', style: 'explode' };
    expect(find(validate(body), 'L4_BEAT_VALUE')).toMatchObject({ path: 'shots[0].beats[0].style', allowed: ['pulse', 'underline', 'highlight', 'shake'] });
    expect(contractCodes(body)).toContain('L4_BEAT_VALUE');
  });

  it('an unknown sfx raises L2_UNKNOWN_ID with the nearest sfx ids (and the contracts agree)', () => {
    const body = baseBody();
    body.shots[0]!.beats[0] = { at: 'a1', sync: 'on', act: 'sfx', ref: 'sfx.pip' };
    const diag = find(validate(body), 'L2_UNKNOWN_ID');
    expect(diag).toMatchObject({ path: 'shots[0].beats[0].ref', msg: 'unknown sfx "sfx.pip"' });
    expect(diag?.allowed?.[0]).toBe('sfx.pop');
    expect(contractCodes(body)).toContain('L2_UNKNOWN_ID');
  });

  it('a camera beat with an unknown move or a bad focus raises both findings', () => {
    const body = baseBody();
    body.shots[0]!.beats[0] = { at: 'a1', sync: 'lead', act: 'camera', move: 'cam.zoom', focus: 'item9' };
    const diags = validate(body);
    expect(find(diags, 'L2_UNKNOWN_ID')).toMatchObject({ path: 'shots[0].beats[0].move' });
    expect(find(diags, 'L4_BEAT_TARGET_ILLEGAL')).toMatchObject({ path: 'shots[0].beats[0].focus' });
  });
});

describe('mutation: slots', () => {
  it('an oversize title raises L3_SLOT_TOO_LONG at the slot (and the contracts agree)', () => {
    const body = baseBody();
    body.shots[0]!.layout.slots!.title = 'x'.repeat(41);
    const diag = find(validate(body), 'L3_SLOT_TOO_LONG');
    expect(diag).toMatchObject({ level: 'error', path: 'shots[0].layout.slots.title', msg: 'slot "title" has 41 chars (max 40); shorten it' });
    expect(contractCodes(body)).toContain('L3_SLOT_TOO_LONG');
  });

  it('an oversize item raises L3_SLOT_TOO_LONG at the item', () => {
    const body = baseBody();
    (body.shots[0]!.layout.slots!.items as { text: string }[])[2]!.text = 'y'.repeat(61);
    expect(find(validate(body), 'L3_SLOT_TOO_LONG')).toMatchObject({ path: 'shots[0].layout.slots.items[2].text', msg: 'item3 has 61 chars (max 60); shorten it' });
  });

  it('too many or too few items raise L3_ITEMS_COUNT (and the contracts agree)', () => {
    const six = baseBody();
    six.shots[0]!.layout.slots!.items = Array.from({ length: 6 }, (_, i) => ({ text: `Item ${i}`, icon: 'icon.lucide.star' }));
    expect(find(validate(six), 'L3_ITEMS_COUNT')).toMatchObject({ path: 'shots[0].layout.slots.items', msg: '"items" needs 2-5 items, got 6' });
    const one = baseBody();
    one.shots[0]!.layout.slots!.items = [{ text: 'Only one', icon: 'icon.lucide.star' }];
    one.shots[0]!.beats = [{ at: 'a1', sync: 'lead', act: 'reveal', target: 'item1' }];
    expect(find(validate(one), 'L3_ITEMS_COUNT')?.msg).toBe('"items" needs 2-5 items, got 1');
    expect(contractCodes(six)).toContain('L3_ITEMS_COUNT');
  });

  it('a missing or empty required slot, an unknown slot and a mistyped slot raise L3_LAYOUT at the slot', () => {
    const missing = baseBody();
    delete missing.shots[0]!.layout.slots!.title;
    expect(find(validate(missing), 'L3_LAYOUT')).toMatchObject({ path: 'shots[0].layout.slots.title', msg: 'required slot "title" is missing or empty' });
    const empty = baseBody();
    empty.shots[0]!.layout.slots!.title = '';
    expect(find(validate(empty), 'L3_LAYOUT')?.path).toBe('shots[0].layout.slots.title');
    const unknown = baseBody();
    unknown.shots[0]!.layout.slots!.sparkles = 'many';
    expect(find(validate(unknown), 'L3_LAYOUT')).toMatchObject({ path: 'shots[0].layout.slots.sparkles' });
    const mistyped = baseBody();
    (mistyped.shots[0]!.layout.slots as Record<string, unknown>).title = 5;
    expect(find(validate(mistyped), 'L3_LAYOUT')?.msg).toBe('slot "title" must be a string');
    expect(contractCodes(missing)).toContain('L3_LAYOUT');
  });

  it('an item without an icon raises L3_LAYOUT; an unknown icon raises L2_UNKNOWN_ID with near ids', () => {
    const noIcon = baseBody();
    delete (noIcon.shots[0]!.layout.slots!.items as { icon?: string }[])[0]!.icon;
    expect(find(validate(noIcon), 'L3_LAYOUT')).toMatchObject({ path: 'shots[0].layout.slots.items[0]', msg: 'items[0] needs an "icon" id' });
    const unknown = baseBody();
    (unknown.shots[0]!.layout.slots!.items as { icon: string }[])[0]!.icon = 'icon.lucide.rocketship';
    const diag = find(validate(unknown), 'L2_UNKNOWN_ID');
    expect(diag).toMatchObject({ path: 'shots[0].layout.slots.items[0].icon', msg: 'unknown icon "icon.lucide.rocketship"' });
    expect(diag?.allowed?.[0]).toBe('icon.lucide.rocket');
    expect(contractCodes(unknown)).toContain('L2_UNKNOWN_ID');
  });

  it('an optional slot written as "" is absent, not an error', () => {
    const body = baseBody();
    body.shots[0]!.layout = { template: 'tpl.title', slots: { title: 'Planes', subtitle: '' } };
    body.shots[0]!.beats = [{ at: 'a1', sync: 'lead', act: 'reveal', target: 'title' }];
    expect(errorsOf(validate(body))).toEqual([]);
    // ... but a beat that targets the absent slot has nothing to point at
    body.shots[0]!.beats = [{ at: 'a1', sync: 'lead', act: 'reveal', target: 'subtitle' }];
    expect(codesOf(validate(body))).toContain('L4_BEAT_TARGET_ILLEGAL');
  });

  it('an unknown template raises L2_UNKNOWN_ID and the other checks of that shot carry on', () => {
    const body = baseBody();
    body.shots[0]!.layout.template = 'tpl.bulets_x';
    const diags = validate(body);
    expect(find(diags, 'L2_UNKNOWN_ID')).toMatchObject({ path: 'shots[0].layout.template', msg: 'unknown template "tpl.bulets_x"' });
    expect(find(diags, 'L2_UNKNOWN_ID')?.allowed?.[0]).toBe('tpl.bullets');
    expect(contractCodes(body)).toContain('L2_UNKNOWN_ID');
  });

  it('an unknown camera move raises L2_UNKNOWN_ID (and the contracts agree)', () => {
    const body = baseBody();
    body.shots[0]!.camera.move = 'cam.rocket';
    expect(find(validate(body), 'L2_UNKNOWN_ID')).toMatchObject({ path: 'shots[0].camera.move', msg: 'unknown camera move "cam.rocket"' });
    expect(contractCodes(body)).toContain('L2_UNKNOWN_ID');
  });
});

describe('mutation: speakers and cast', () => {
  it('an unknown cast member raises L5_UNKNOWN_SPEAKER with the cast ids (and the contracts agree)', () => {
    const body = baseBody();
    body.shots[0]!.lines[0]!.speaker = 'ghost';
    const diag = find(validate(body), 'L5_UNKNOWN_SPEAKER');
    expect(diag).toMatchObject({ level: 'error', path: 'shots[0].lines[0].speaker', msg: 'line speaks as "ghost", who is not in the cast' });
    expect(diag?.allowed).toEqual(expect.arrayContaining(['narr', 'guest']));
    expect(contractCodes(body)).toContain('L5_UNKNOWN_SPEAKER');
  });

  it('a cast member removed from the context makes every line of that speaker unknown', () => {
    const body = baseBody();
    body.shots[0]!.lines[1]!.speaker = 'guest';
    const ctx = { ...ctxFor(body), cast: cast.filter((c) => c.id !== 'guest') };
    expect(validate(body, ctx).filter((d) => d.code === 'L5_UNKNOWN_SPEAKER')).toHaveLength(1);
  });

  it('autofix snaps a near-miss speaker to the unique nearest cast id, and leaves a far one alone', () => {
    const near = baseBody();
    near.shots[0]!.lines[0]!.speaker = 'narrr';
    const out = fixed(near);
    expect(out.body.shots[0]?.lines[0]?.speaker).toBe('narr');
    expect(out.fixes.join()).toContain('1 cast reference moved to the nearest cast id');
    const far = baseBody();
    far.shots[0]!.lines[0]!.speaker = 'ghost';
    expect(fixed(far).body.shots[0]?.lines[0]?.speaker).toBe('ghost');
  });
});

describe('mutation: the script lock', () => {
  it('changed wording raises L5_SCRIPT_LOCK at the line and shows the expected text', () => {
    const body = baseBody();
    const ctx = ctxFor(body);
    body.shots[0]!.lines[0]!.text = 'Every plane fights five forces.';
    const diag = find(validate(body, ctx), 'L5_SCRIPT_LOCK');
    expect(diag).toMatchObject({ level: 'error', path: 'shots[0].lines[0].text' });
    expect(diag?.msg).toBe('line 1 changes the script wording; expected "Every plane fights four forces."');
  });

  it('a missing line raises L5_SCRIPT_LOCK at the shots', () => {
    const body = baseBody();
    const ctx = ctxFor(body);
    body.shots[0]!.lines.pop();
    const diag = find(validate(body, ctx), 'L5_SCRIPT_LOCK');
    expect(diag).toMatchObject({ path: 'shots' });
    expect(diag?.msg).toBe('1 staged line for 2 script lines: copy every script line exactly once, in order, and spread them over the shots');
  });

  it('an extra line and a changed speaker raise it too', () => {
    const body = baseBody();
    const ctx = ctxFor(body);
    body.shots[0]!.lines.push({ speaker: 'narr', text: 'And one more thing.', pause_after_ms: 0 });
    expect(find(validate(body, ctx), 'L5_SCRIPT_LOCK')?.msg).toContain('3 staged lines for 2 script lines');
    const swapped = baseBody();
    const ctx2 = ctxFor(swapped);
    swapped.shots[0]!.lines[0]!.speaker = 'guest';
    expect(find(validate(swapped, ctx2), 'L5_SCRIPT_LOCK')).toMatchObject({ path: 'shots[0].lines[0].speaker', allowed: ['narr'] });
  });

  it('markers, whitespace and the way the lines are spread over shots do not matter', () => {
    const body = baseBody();
    const ctx = ctxFor(body);
    const [first, second] = body.shots[0]!.lines as [SceneBodyWire['shots'][number]['lines'][number], SceneBodyWire['shots'][number]['lines'][number]];
    const split: SceneBodyWire = {
      shots: [
        { ...clone(body).shots[0]!, lines: [{ ...first, text: ' Every   plane fights {#a4}four forces. ' }], beats: [{ at: 'a4', sync: 'lead', act: 'reveal', target: 'title' }] },
        { ...clone(body).shots[0]!, lines: [second] },
      ],
    };
    expect(codesOf(validate(split, ctx))).not.toContain('L5_SCRIPT_LOCK');
  });

  it('is not raised for silent shots in between', () => {
    const body = baseBody();
    const ctx = ctxFor(body);
    const reaction = { ...clone(body).shots[0]!, lines: [], beats: [{ at: 'start' as const, sync: 'on' as const, act: 'reveal' as const, target: 'title' }], hold_ms: 1000 as const };
    body.shots.push(reaction);
    expect(codesOf(validate(body, ctx))).not.toContain('L5_SCRIPT_LOCK');
  });
});

describe('shot and scene budgets', () => {
  it('a scene needs one to four shots', () => {
    const none: SceneBodyWire = { shots: [] };
    expect(find(validate(none, ctxFor(baseBody())), 'L5_SHOT_COUNT')).toMatchObject({ path: 'shots', msg: 'a scene has 1-4 shots, this one has 0' });
    const five = baseBody();
    five.shots = Array.from({ length: 5 }, () => clone(baseBody()).shots[0]!);
    expect(find(validate(five, ctxFor(baseBody())), 'L5_SHOT_COUNT')?.msg).toBe('a scene has 1-4 shots, this one has 5');
  });

  it('a shot of more than 22 words is a warning, more than 30 an error', () => {
    const make = (n: number): SceneBodyWire => {
      const body = baseBody();
      const text = Array.from({ length: n }, (_, i) => (i === 3 ? '{#a1}word' : 'word')).join(' ');
      body.shots[0]!.lines = [{ speaker: 'narr', text: `${text}.`, pause_after_ms: 250 }];
      body.shots[0]!.beats = [{ at: 'a1', sync: 'lead', act: 'reveal', target: 'item1' }];
      return body;
    };
    const shotWords = (diags: PlannerDiag[]) => diags.filter((d) => d.code === 'L5_WORDS_SHOT').map((d) => `${d.level}`);
    expect(shotWords(validate(make(22)))).toEqual([]);
    expect(shotWords(validate(make(23)))).toEqual(['warn']);
    expect(shotWords(validate(make(30)))).toEqual(['warn']);
    expect(shotWords(validate(make(31)))).toEqual(['error']);
    expect(find(validate(make(31)), 'L5_WORDS_SHOT')).toMatchObject({ path: 'shots[0].lines', msg: 'the shot speaks 31 words (max 30); split the scene into more shots' });
  });

  it('a sentence of more than 15 words warns, more than 20 is an error; an actor line is held to 20', () => {
    const sentence = (n: number): string => `{#a1}${Array.from({ length: n }, () => 'word').join(' ')}.`;
    const make = (n: number, speaker = 'narr'): SceneBodyWire => {
      const body = baseBody();
      body.shots[0]!.lines = [{ speaker, text: sentence(n), pause_after_ms: 250 }];
      body.shots[0]!.beats = [{ at: 'a1', sync: 'lead', act: 'reveal', target: 'item1' }];
      return body;
    };
    const levels = (body: SceneBodyWire) => validate(body).filter((d) => d.code === 'L5_WORDS_SENTENCE' || d.code === 'L5_WORDS_LINE').map((d) => `${d.code}:${d.level}`);
    expect(levels(make(15))).toEqual([]);
    expect(levels(make(16))).toEqual(['L5_WORDS_SENTENCE:warn']);
    expect(levels(make(20))).toEqual(['L5_WORDS_SENTENCE:warn']);
    expect(levels(make(21))).toEqual(['L5_WORDS_SENTENCE:error']);
    expect(levels(make(21, 'guest'))).toEqual(['L5_WORDS_LINE:error']);
  });

  it('a shot without lines needs hold_ms of at least 1000', () => {
    const body = baseBody();
    body.shots[0]!.lines = [];
    body.shots[0]!.beats = [{ at: 'start', sync: 'on', act: 'reveal', target: 'title' }];
    const ctx = ctxFor(body, { script: { ...ctxFor(body).script, lines: [] } });
    expect(find(validate(body, ctx), 'L5_SILENT_HOLD')).toMatchObject({ path: 'shots[0].hold_ms', msg: 'a shot without lines needs hold_ms of at least 1000, got 0' });
    body.shots[0]!.hold_ms = 1000;
    expect(codesOf(validate(body, ctx))).not.toContain('L5_SILENT_HOLD');
  });

  it('pauses and holds outside the allowed lists raise L5_PAUSE_VALUE and L5_HOLD_VALUE, and autofix clamps them', () => {
    const body = baseBody();
    body.shots[0]!.lines[0]!.pause_after_ms = 300 as 250;
    body.shots[0]!.hold_ms = 1500 as 1000;
    const diags = validate(body);
    expect(find(diags, 'L5_PAUSE_VALUE')).toMatchObject({ path: 'shots[0].lines[0].pause_after_ms', allowed: ['0', '250', '500', '800', '1200'] });
    expect(find(diags, 'L5_HOLD_VALUE')).toMatchObject({ path: 'shots[0].hold_ms', allowed: ['0', '1000', '2000', '3000'] });
    const out = fixed(body);
    expect(out.body.shots[0]?.lines[0]?.pause_after_ms).toBe(250);
    expect(out.body.shots[0]?.hold_ms).toBe(2000); // 1500 is halfway: the longer hold wins
    expect(errorsOf(validate(out.body))).toEqual([]);
  });
});

describe('mutation: variety', () => {
  const bullets = (): SceneBodyWire['shots'][number] => clone(baseBody()).shots[0] as SceneBodyWire['shots'][number];

  it('the same template in consecutive shots raises L6_TEMPLATE_REPEAT on the later shot', () => {
    const body = baseBody();
    body.shots = [bullets(), bullets(), bullets()];
    const ctx = ctxFor(body, { script: { ...ctxFor(body).script, lines: [] } });
    const repeats = validate(body, ctx).filter((d) => d.code === 'L6_TEMPLATE_REPEAT');
    expect(repeats.map((d) => [d.level, d.path])).toEqual([
      ['error', 'shots[1].layout.template'],
      ['error', 'shots[2].layout.template'],
    ]);
    expect(repeats[0]?.msg).toBe('tpl.bullets twice in a row (s3.1 and s3.2); use a different template for one of them');
    expect(repeats[0]?.allowed).toEqual(view.ids('template').filter((id) => id !== 'tpl.bullets' && !['tpl.title', 'tpl.outro'].includes(id)));
  });

  it('the first shot repeating the previous scene last template is charged to this scene', () => {
    const body = baseBody();
    const hit = validate(body, ctxFor(body, { prevLastTemplate: 'tpl.bullets' })).filter((d) => d.code === 'L6_TEMPLATE_REPEAT');
    expect(hit).toHaveLength(1);
    expect(hit[0]).toMatchObject({ level: 'error', path: 'shots[0].layout.template', scene: 's3' });
  });

  it('ending on the template the next scene plans to open with is only a warning here (the error is charged to that scene)', () => {
    const body = baseBody();
    const hit = validate(body, ctxFor(body, { nextLeadTemplate: 'tpl.bullets' })).filter((d) => d.code === 'L6_TEMPLATE_REPEAT');
    expect(hit.map((d) => [d.level, d.path])).toEqual([['warn', 'shots[0].layout.template']]);
  });

  it('a first shot that is not the planned lead template is a warning', () => {
    const body = baseBody();
    const ctx = ctxFor(body);
    ctx.script.lead_template = 'tpl.callout';
    expect(find(validate(body, ctx), 'L6_LEAD_MISMATCH')).toMatchObject({ level: 'warn', path: 'shots[0].layout.template', allowed: ['tpl.callout'] });
  });

  it('never complains about repeats when the catalog has nothing to take the template place', () => {
    const only = catalogView({ ...syntheticCatalog(1), manifests: syntheticCatalog(1).manifests.filter((m) => m.kind !== 'template' || ['tpl.bullets', 'tpl.title', 'tpl.outro'].includes(m.id)) });
    const body = baseBody();
    body.shots = [bullets(), bullets()];
    const ctx = ctxFor(body, { script: { ...ctxFor(body).script, lines: [] } });
    expect(codesOf(validate(body, ctx, only))).not.toContain('L6_TEMPLATE_REPEAT');
  });

});

describe('text hygiene (L8) in a staged scene', () => {
  const withText = (text: string): SceneBodyWire => {
    const body = baseBody();
    body.shots[0]!.lines = [{ speaker: 'narr', text: `{#a1}${text}`, pause_after_ms: 250 }];
    body.shots[0]!.beats = [{ at: 'a1', sync: 'lead', act: 'reveal', target: 'item1' }];
    return body;
  };
  const hits = (text: string) => validate(withText(text)).filter((d) => d.code.startsWith('L8_') || d.code === 'L4_ANCHOR_SYNTAX').map((d) => `${d.code}:${d.level}`);

  it.each([
    ['visit https://example.com today', ['L8_URL:warn']],
    ['visit www.example.org today', ['L8_URL:warn']],
    ['go to example.com now', ['L8_URL:warn']],
    ['a rocket 🚀 launches', ['L8_EMOJI:warn']],
    ['this is **bold** text', ['L8_MARKDOWN:warn']],
    ['run `npm install` first', ['L8_MARKDOWN:warn']],
    ['see [the docs](http://x.y/z)', ['L8_URL:warn', 'L8_MARKDOWN:warn']],
    ['he said "stop and left', ['L8_QUOTES:warn']],
    ['costs $5 at home', ['L8_SYMBOL:warn']],
    ['email me @ noon', ['L8_SYMBOL:warn']],
    ['about 40% of cases', ['L8_SYMBOL:info']],
    ['salt & pepper', ['L8_SYMBOL:info']],
  ])('"%s"', (text, expected) => {
    expect(hits(text)).toEqual(expected);
  });

  it('digits, acronyms, apostrophes, balanced quotes and plain punctuation are fine', () => {
    for (const text of ['In 1969, 12 people walked on the Moon.', 'NASA and the F B I were there.', "It's the world's biggest — and oldest — library.", 'He said "stop" and left.', 'Wait... what?!']) {
      expect(hits(text)).toEqual([]);
    }
  });

  it('flags the same problems on slides, minus the spoken-only rules', () => {
    const body = baseBody();
    body.shots[0]!.layout.slots!.title = 'See www.example.org';
    expect(find(validate(body), 'L8_URL')).toMatchObject({ level: 'warn', path: 'shots[0].layout.slots.title' });
    body.shots[0]!.layout.slots!.title = 'Costs $5 "fine';
    expect(codesOf(validate(body)).filter((c) => c.startsWith('L8_'))).toEqual([]);
  });

  it('a line longer than 220 characters raises L8_LINE_LENGTH (the contracts would reject it)', () => {
    const body = withText(`${'word '.repeat(50)}end.`);
    expect(find(validate(body), 'L8_LINE_LENGTH')).toMatchObject({ level: 'error', path: 'shots[0].lines[0].text' });
  });
});

describe('autofix', () => {
  it('canonicalizes loosely written markers and collapses whitespace in lines and slots', () => {
    const body = baseBody();
    body.shots[0]!.lines[1]!.text = '{# A1 } Lift  pulls it up,   {#a2}weight pulls it down, and {# a3 }thrust pushes it forward. ';
    body.shots[0]!.layout.slots!.title = '  Four   forces on a plane ';
    const out = fixed(body);
    expect(out.body.shots[0]?.lines[1]?.text).toBe('{#a1}Lift pulls it up, {#a2}weight pulls it down, and {#a3}thrust pushes it forward.');
    expect(out.body.shots[0]?.layout.slots?.title).toBe('Four forces on a plane');
    expect(out.fixes.join('\n')).toContain('whitespace collapsed in 1 slot text');
    expect(errorsOf(validate(out.body))).toEqual([]);
  });

  it('keeps a stacked marker pair and a trailing marker where they were', () => {
    const body = baseBody();
    body.shots[0]!.lines[1]!.text = 'Lift {#a1}{#a2}pulls it up, weight pulls it down, and thrust pushes it forward {#a3}';
    body.shots[0]!.beats.push({ at: 'end', sync: 'on', act: 'sfx', ref: 'sfx.pop' });
    const out = fixed(body);
    expect(out.body.shots[0]?.lines[1]?.text).toBe('Lift {#a1}{#a2}pulls it up, weight pulls it down, and thrust pushes it forward {#a3}');
    expect(fixed(out.body).fixes).toEqual([]);
  });

  it('leaves a line with a malformed marker alone (apart from whitespace): rewriting would lose where the marker was meant to sit', () => {
    const body = baseBody();
    body.shots[0]!.lines[1]!.text = 'Lift pulls  it{#a1}up, {#a2}weight pulls it down, and {#a3}thrust pushes it forward.';
    const out = fixed(body);
    expect(out.body.shots[0]?.lines[1]?.text).toBe('Lift pulls it{#a1}up, {#a2}weight pulls it down, and {#a3}thrust pushes it forward.');
    expect(find(validate(out.body), 'L4_ANCHOR_SYNTAX')).toBeDefined();
  });

  it('sorts beats by anchor, start first and end last, keeping the order of equal anchors', () => {
    const body = baseBody();
    body.shots[0]!.beats = [
      { at: 'end', sync: 'on', act: 'sfx', ref: 'sfx.ding' },
      { at: 'a3', sync: 'lead', act: 'reveal', target: 'item3' },
      { at: 'a1', sync: 'lead', act: 'reveal', target: 'item1' },
      { at: 'a1', sync: 'on', act: 'sfx', ref: 'sfx.pop' },
      { at: 'a2', sync: 'lead', act: 'reveal', target: 'item2' },
      { at: 'start', sync: 'on', act: 'sfx', ref: 'sfx.whoosh' },
    ];
    const out = fixed(body);
    expect(out.body.shots[0]?.beats.map((b) => `${b.at}:${b.act}`)).toEqual(['start:sfx', 'a1:reveal', 'a1:sfx', 'a2:reveal', 'a3:reveal', 'end:sfx']);
    expect(out.fixes.join()).toContain('beats of 1 shot sorted by anchor');
    expect(fixed(out.body).fixes).toEqual([]);
  });

  it('snaps a near-miss id to the unique nearest one and reports it, but not an id with two equally near neighbours', () => {
    const body = baseBody();
    body.shots[0]!.camera.move = 'cam.drfit';
    (body.shots[0]!.layout.slots!.items as { icon: string }[])[0]!.icon = 'icon.lucide.trending_u';
    const out = fixed(body);
    expect(out.body.shots[0]?.camera.move).toBe('cam.drift');
    expect((out.body.shots[0]?.layout.slots?.items as { icon: string }[])[0]?.icon).toBe('icon.lucide.trending_up');
    expect(out.fixes).toEqual(expect.arrayContaining(['shots[0].camera.move: "cam.drfit" -> "cam.drift" (nearest catalog id)']));
    const ambiguous = baseBody();
    ambiguous.shots[0]!.camera.move = 'cam.dri'; // drift (2 edits) only: snaps; but "cam." + one letter is equally far from both moves
    ambiguous.shots[0]!.beats[0] = { at: 'a1', sync: 'on', act: 'camera', move: 'cam.', focus: 'full' };
    const out2 = fixed(ambiguous);
    expect(out2.body.shots[0]?.camera.move).toBe('cam.drift');
    expect((out2.body.shots[0]?.beats[0] as { move: string }).move).toBe('cam.');
  });

  it('is idempotent for every mutation above and never makes a scene worse', () => {
    const mutations: ((b: SceneBodyWire) => void)[] = [
      (b) => (b.shots[0]!.layout.template = 'TPL.BULLETS'),
      (b) => (b.shots[0]!.lines[0]!.pause_after_ms = 100 as 0),
      (b) => (b.shots[0]!.hold_ms = 900 as 1000),
      (b) => (b.shots[0]!.lines[0]!.text = '  Every   plane fights four forces.  '),
      (b) => (b.shots[0]!.lines[1]!.text = '{#A1}Lift pulls it up, {#A2}weight pulls it down, and {#A3}thrust pushes it forward.'),
      (b) => b.shots[0]!.beats.reverse(),
      (b) => (b.shots[0]!.lines[0]!.text = 'Every {#a5}plane {#a6}fights four forces.'),
    ];
    for (const mutate of mutations) {
      const body = baseBody();
      mutate(body);
      const before = errorsOf(validate(body)).length;
      const once = fixed(body);
      const twice = fixed(once.body);
      expect(twice.fixes).toEqual([]);
      expect(twice.body).toEqual(once.body);
      expect(errorsOf(validate(once.body)).length).toBeLessThanOrEqual(before);
      expect(once.body).not.toBe(body); // a copy: the caller's object is never mutated
    }
  });

  it('does not mutate its input', () => {
    const body = baseBody();
    body.shots[0]!.layout.template = 'TPL.BULLETS';
    const snapshot = structuredClone(body);
    fixed(body);
    expect(body).toEqual(snapshot);
  });
});

describe('every finding is registered, stable and complete', () => {
  it('uses only registered codes, a path or a scene, and a level', () => {
    const body = baseBody();
    body.shots[0]!.layout.template = 'TPL.Bullets';
    body.shots[0]!.lines[0]!.speaker = 'ghost';
    body.shots[0]!.beats = [];
    body.shots[0]!.hold_ms = 1500 as 0;
    const diags = validate(body);
    expect(diags.length).toBeGreaterThan(3);
    for (const d of diags) {
      expect(Object.keys(FINDING_CODES)).toContain(d.code);
      expect(['error', 'warn', 'info']).toContain(d.level);
      expect(d.msg.length).toBeGreaterThan(5);
      expect(d.scene).toBe('s3');
      expect(d.ref).toMatch(/^s3(\.\d+(\.\d+|\.beats\[\d+\])?)?$/);
      expect(d.path ?? '').not.toMatch(/^script/);
    }
  });

  it('finds the same problems in the same order every time', () => {
    const body = baseBody();
    body.shots[0]!.lines[0]!.speaker = 'ghost';
    body.shots[0]!.layout.slots!.title = 'x'.repeat(50);
    expect(JSON.stringify(validate(body))).toBe(JSON.stringify(validate(body)));
  });

  it('never throws on structurally odd input', () => {
    const odd = { shots: [{ layout: { template: 5 }, camera: {}, lines: [{ speaker: 3, text: null, pause_after_ms: 'x' }], beats: [{}, null], hold_ms: 'x' }] } as unknown as SceneBodyWire;
    const ctx: SceneContext = ctxFor(baseBody());
    expect(() => validate(odd, ctx)).not.toThrow();
    expect(errorCodes(validate(odd, ctx)).length).toBeGreaterThan(0);
  });
});
