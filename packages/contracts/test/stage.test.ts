import { readFileSync } from 'node:fs';
import path from 'node:path';
import { catalogView, loadCatalog } from '@ideareel/catalog';
import { describe, expect, it } from 'vitest';
import type { Cast, Shot, Storyboard } from '../src/index.ts';
import { checkStage, DEFAULT_EXPR, DEFAULT_POSE, FACING_VALUES, flattenLayout, layoutActors, LOOK_VALUES } from '../src/index.ts';
import { validateStoryboard } from '../src/validate.ts';

// The stage of talking-head shots: actors (slots, count, characters, poses, expressions, facing) and actor beats (who, value, point target).
// Every mutation of the cartoon golden must raise its own code with a ref that names the actor or the beat.

const view = catalogView(loadCatalog());
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', '..');
const cartoon = JSON.parse(readFileSync(path.join(root, 'fixtures', 'golden', 'cartoon', 'storyboard.json'), 'utf8')) as Storyboard;

const fresh = (): Storyboard => structuredClone(cartoon);
const shotOf = (sb: Storyboard, id: string): Shot => sb.scenes.flatMap((s) => s.shots).find((s) => s.id === id) as Shot;
type Actor = { who: string; slot: string; pose: string; expr: string; facing: string };
const actorsOf = (shot: Shot): Actor[] => shot.layout.actors as Actor[];
type ValueBeat = { at: string; sync: string; act: string; who: string; value: string };
const beatsOf = (shot: Shot): ValueBeat[] => shot.beats as unknown as ValueBeat[];
const findings = (sb: Storyboard) => validateStoryboard(sb, view).diags.filter((d) => d.level === 'error').map((d) => [d.code, d.ref]);

describe('the cartoon golden', () => {
  it('validates with no finding at all', () => {
    const r = validateStoryboard(cartoon, view);
    expect(r.diags).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it('uses every talking-head template of the catalog, a narrator without a body, and two different characters', () => {
    const templates = new Set(cartoon.scenes.flatMap((s) => s.shots.map((sh) => String(sh.layout.template))));
    for (const id of view.ids('template').filter((t) => view.template(t).talkingHead)) expect(templates.has(id), id).toBe(true);
    expect(cartoon.cast.map((c) => [c.id, c.role, c.char])).toEqual([['narr', 'narrator', 'none'], ['juno', 'actor', 'char.juno'], ['kai', 'actor', 'char.kai']]);
    expect(new Set(cartoon.cast.map((c) => c.voice)).size).toBe(3);
  });
});

describe('actors: mutations', () => {
  const cases: [string, (sb: Storyboard) => void, string, string][] = [
    ['a pose the character does not have', (sb) => (actorsOf(shotOf(sb, 's2.1'))[0]!.pose = 'pose.moonwalk'), 'L2_UNKNOWN_ID', 's2.1.layout.actors[0]'],
    ['an expression the character does not have', (sb) => (actorsOf(shotOf(sb, 's2.1'))[1]!.expr = 'expr.furious'), 'L2_UNKNOWN_ID', 's2.1.layout.actors[1]'],
    ['a slot the template does not have', (sb) => (actorsOf(shotOf(sb, 's2.1'))[1]!.slot = 'center'), 'L3_ACTOR_SLOT', 's2.1.layout.actors[1]'],
    ['two actors on one slot', (sb) => (actorsOf(shotOf(sb, 's2.1'))[1]!.slot = 'left'), 'L3_ACTOR_SLOT', 's2.1.layout.actors[1]'],
    ['one actor in a template that needs two', (sb) => actorsOf(shotOf(sb, 's2.1')).pop(), 'L3_ACTOR_COUNT', 's2.1.layout.actors'],
    ['three actors in a template that takes two', (sb) => actorsOf(shotOf(sb, 's2.1')).push({ who: 'narr', slot: 'center', pose: '', expr: '', facing: 'auto' }), 'L3_ACTOR_COUNT', 's2.1.layout.actors'],
    ['no actor at all', (sb) => (shotOf(sb, 's2.2').layout.actors = []), 'L3_ACTOR_COUNT', 's2.2.layout.actors'],
    ['an actor without a character', (sb) => (actorsOf(shotOf(sb, 's2.1'))[0]!.who = 'narr'), 'L7_ACTOR_NO_CHARACTER', 's2.1.layout.actors[0]'],
    ['someone who is not in the cast', (sb) => (actorsOf(shotOf(sb, 's2.1'))[1]!.who = 'zed'), 'L7_UNKNOWN_ACTOR', 's2.1.layout.actors[1]'],
    ['the same cast member twice', (sb) => (actorsOf(shotOf(sb, 's2.1'))[1]!.who = 'juno'), 'L7_ACTOR_DUP', 's2.1.layout.actors[1]'],
    ['a facing that does not exist', (sb) => (actorsOf(shotOf(sb, 's2.1'))[0]!.facing = 'up'), 'L3_ACTOR_FACING', 's2.1.layout.actors[0]'],
    ['an actor entry without a slot', (sb) => delete (actorsOf(shotOf(sb, 's2.1'))[0] as Partial<Actor>).slot, 'L3_LAYOUT', 's2.1.layout.actors[0]'],
    ['actors that are not a list', (sb) => (shotOf(sb, 's2.1').layout.actors = 'juno and kai'), 'L3_LAYOUT', 's2.1.layout.actors'],
    ['an actor on a template without a stage', (sb) => (shotOf(sb, 's1.1').layout.actors = [{ who: 'juno', slot: 'left', pose: 'pose.idle', expr: 'expr.neutral', facing: 'auto' }]), 'L3_LAYOUT', 's1.1.layout.actors'],
  ];

  it.each(cases)('%s raises %s, ref %s', (_name, mutate, code, ref) => {
    const sb = fresh();
    mutate(sb);
    const hit = validateStoryboard(sb, view).diags.find((d) => d.code === code && d.ref === ref);
    expect(hit, JSON.stringify(findings(sb))).toMatchObject({ level: 'error' });
  });

  it('lists the allowed values: the character\'s poses, the template\'s slots, the facings', () => {
    const sb = fresh();
    const actors = actorsOf(shotOf(sb, 's2.1'));
    actors[0]!.pose = 'pose.moonwalk';
    actors[1]!.slot = 'middle';
    actors[0]!.facing = 'up';
    const problems = checkStage(shotOf(sb, 's2.1').layout, shotOf(sb, 's2.1').beats, view.template('tpl.dialogue_two'), new Map(sb.cast.map((c): [string, Cast] => [c.id, c])), view);
    expect(problems.find((p) => p.code === 'L2_UNKNOWN_ID')?.allowed).toEqual(view.character('char.juno').poses);
    expect(problems.find((p) => p.code === 'L3_ACTOR_SLOT')?.allowed).toEqual(['left', 'right']);
    expect(problems.find((p) => p.code === 'L3_ACTOR_FACING')?.allowed).toEqual([...FACING_VALUES]);
    expect(problems.map((p) => p.at)).toContain('layout.actors[0].pose');
  });

  it('accepts an empty pose or expression (the compiler fills in the rest pose and the neutral face) and an absent facing', () => {
    const sb = fresh();
    const actors = actorsOf(shotOf(sb, 's2.1'));
    actors[0]!.pose = '';
    actors[0]!.expr = '';
    delete (actors[1] as Partial<Actor>).facing;
    expect(findings(sb)).toEqual([]);
    expect([DEFAULT_POSE, DEFAULT_EXPR]).toEqual(['pose.idle', 'expr.neutral']);
    expect(view.character('char.juno').poses).toContain(DEFAULT_POSE);
    expect(view.character('char.juno').expressions).toContain(DEFAULT_EXPR);
  });

  it('reports a variant its character does not have once, as a cast finding, not at every shot the actor stands in', () => {
    const sb = fresh();
    sb.cast[2]!.variant = 'cape';
    expect(findings(sb)).toEqual([['L2_UNKNOWN_ID', 'cast.kai']]);
  });
});

describe('actor beats: mutations', () => {
  const cases: [string, (sb: Storyboard) => void, string, string][] = [
    ['an unknown expression', (sb) => (beatsOf(shotOf(sb, 's2.1'))[1]!.value = 'expr.sad-ish'), 'L4_BEAT_VALUE', 's2.1.beats[1]'],
    ['a pose beat that carries an expression', (sb) => (beatsOf(shotOf(sb, 's2.2'))[0]!.value = 'expr.smug'), 'L4_BEAT_VALUE', 's2.2.beats[0]'],
    ['an unknown emote', (sb) => (beatsOf(shotOf(sb, 's2.1'))[3]!.value = 'emote.party'), 'L4_BEAT_VALUE', 's2.1.beats[3]'],
    ['a gaze that is not one', (sb) => (beatsOf(shotOf(sb, 's2.1'))[0]!.value = 'backwards'), 'L4_BEAT_VALUE', 's2.1.beats[0]'],
    ['an empty value', (sb) => (beatsOf(shotOf(sb, 's2.1'))[1]!.value = ''), 'L4_BEAT_VALUE', 's2.1.beats[1]'],
    ['someone who is not in the cast', (sb) => (beatsOf(shotOf(sb, 's2.1'))[2]!.who = 'zed'), 'L7_UNKNOWN_ACTOR', 's2.1.beats[2]'],
    ['someone in the cast who is not on stage in the shot', (sb) => (beatsOf(shotOf(sb, 's2.2'))[0]!.who = 'juno'), 'L7_BEAT_OFF_STAGE', 's2.2.beats[0]'],
    ['the narrator, who has no body', (sb) => (beatsOf(shotOf(sb, 's2.1'))[2]!.who = 'narr'), 'L7_BEAT_OFF_STAGE', 's2.1.beats[2]'],
    ['a point at a slot nobody stands on', (sb) => (shotOf(sb, 's4.1').beats.find((b) => b.act === 'point') as { target: string }).target = 'center', 'L4_BEAT_TARGET_ILLEGAL', 's4.1.beats[2]'],
  ];

  it.each(cases)('%s raises %s, ref %s', (_name, mutate, code, ref) => {
    const sb = fresh();
    mutate(sb);
    const hit = validateStoryboard(sb, view).diags.find((d) => d.code === code && d.ref === ref);
    expect(hit, JSON.stringify(findings(sb))).toMatchObject({ level: 'error' });
  });

  it('lists the vocabulary of the act: the gaze values, the character\'s emotes', () => {
    const sb = fresh();
    const shot = shotOf(sb, 's2.1');
    beatsOf(shot)[0]!.value = 'sideways';
    beatsOf(shot)[3]!.value = 'emote.party';
    const problems = checkStage(shot.layout, shot.beats, view.template('tpl.dialogue_two'), new Map(sb.cast.map((c): [string, Cast] => [c.id, c])), view);
    expect(problems.map((p) => [p.at, p.allowed])).toEqual([
      ['beats[0].value', [...LOOK_VALUES]],
      ['beats[3].value', view.character('char.juno').emotes],
    ]);
  });

  it('does not repeat itself: an act the template does not support is one finding, not also an off-stage one', () => {
    const sb = fresh();
    shotOf(sb, 's1.1').beats.push({ at: 'a1', sync: 'on', act: 'pose', who: 'juno', value: 'pose.talk' }); // tpl.title has no stage
    expect(findings(sb)).toEqual([['L4_BEAT_ACT_UNSUPPORTED', 's1.1.beats[2]']]);
  });

  it('lets a point beat aim at an occupied actor slot, a slot of the layout, and nothing else', () => {
    const sb = fresh();
    const point = shotOf(sb, 's4.1').beats.find((b) => b.act === 'point') as { target: string };
    expect(point.target).toBe('right');
    for (const target of ['left', 'right', 'lower_third']) {
      point.target = target;
      expect(findings(sb), target).toEqual([]);
    }
    point.target = 'headline';
    expect(findings(sb)).toEqual([['L4_BEAT_TARGET_ILLEGAL', 's4.1.beats[2]']]);
  });

  it('lets the camera focus on an occupied actor slot and rejects an empty one', () => {
    const sb = fresh();
    shotOf(sb, 's6.1').camera.focus = 'host';
    expect(findings(sb)).toEqual([]);
    shotOf(sb, 's6.1').camera.focus = 'left';
    expect(findings(sb)).toEqual([['L4_BEAT_TARGET_ILLEGAL', 's6.1']]);
  });
});

describe('flattenLayout and the stage', () => {
  const dialogue = view.template('tpl.dialogue_two');

  it('exposes the occupied actor slots as targets, in layout order, after the text slots', () => {
    const shot = shotOf(fresh(), 's2.1');
    expect(flattenLayout(shot.layout, dialogue).flat.targets).toEqual(['lower_third', 'left', 'right']);
    expect(flattenLayout({ ...shot.layout, actors: [(shot.layout.actors as unknown[])[1]] }, dialogue).flat.targets).toEqual(['lower_third', 'right']);
  });

  it('exposes only slots the template has, once, and none for a template without a stage', () => {
    const shot = shotOf(fresh(), 's2.1');
    const twice = [...(shot.layout.actors as unknown[]), { who: 'juno', slot: 'left', pose: '', expr: '' }, { who: 'kai', slot: 'nowhere', pose: '', expr: '' }, 'junk'];
    expect(flattenLayout({ ...shot.layout, actors: twice }, dialogue).flat.targets).toEqual(['lower_third', 'left', 'right']);
    expect(flattenLayout({ template: 'tpl.title', slots: { title: 'T' }, actors: [{ who: 'juno', slot: 'left' }] }, view.template('tpl.title')).flat.targets).toEqual(['title']);
  });

  it('is unchanged for layouts without actors', () => {
    expect(flattenLayout({ template: 'tpl.title', slots: { title: 'T', subtitle: 'S' } }, view.template('tpl.title')).flat.targets).toEqual(['title', 'subtitle']);
    expect(flattenLayout({ template: 'tpl.title', slots: { title: 'T' }, actors: [] }, view.template('tpl.title')).flat.targets).toEqual(['title']);
  });

  it('layoutActors keeps only the entries that name a cast member and a slot', () => {
    expect(layoutActors({ actors: [{ who: 'a', slot: 'left' }, { who: 'b' }, null, 'x', { who: 3, slot: 'right' }] }).map((a) => [a.who, a.slot])).toEqual([['a', 'left']]);
    expect(layoutActors({ actors: 'none' })).toEqual([]);
    expect(layoutActors({})).toEqual([]);
  });
});
