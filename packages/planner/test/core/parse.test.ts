import { describe, expect, it } from 'vitest';
import { formatRepairErrors, parseSceneJson, parseScriptJson } from '../../src/core/index.ts';
import { codesOf, gallery, golden, schemas, wireOf } from './helpers.ts';

// L1: model text -> typed wire value + findings. Never throws; every failure has a JSON path and, for closed vocabularies, the nearest ids.

const scene = (i = 1): ReturnType<typeof wireOf>['scenes'][number] => wireOf(golden).scenes[i] as ReturnType<typeof wireOf>['scenes'][number];
const script = () => wireOf(golden).script;
const asText = (v: unknown): string => JSON.stringify(v);

describe('parseSceneJson', () => {
  it('parses the wire form of a golden scene exactly', () => {
    const body = scene();
    const { value, diags } = parseSceneJson(asText(body), schemas);
    expect(diags).toEqual([]);
    expect(value).toEqual(body);
  });

  it('strips a ```json fence and reports it as info', () => {
    const { value, diags } = parseSceneJson(`\`\`\`json\n${asText(scene())}\n\`\`\``, schemas);
    expect(value).toEqual(scene());
    expect(diags).toEqual([{ level: 'info', code: 'L1_JSON_CLEANED', msg: 'removed a code fence before parsing' }]);
    expect(parseSceneJson(`\`\`\`\n${asText(scene())}\n\`\`\``, schemas).value).toEqual(scene());
  });

  it('takes the outermost braces when the model adds prose around the object', () => {
    const { value, diags } = parseSceneJson(`Here is the scene:\n${asText(scene())}\nHope that helps!`, schemas);
    expect(value).toEqual(scene());
    expect(diags.map((d) => d.code)).toEqual(['L1_JSON_CLEANED']);
  });

  it('reports invalid JSON and empty responses without throwing', () => {
    for (const text of ['{"shots": [', 'not json at all', '[]']) {
      const r = parseSceneJson(text, schemas);
      expect(r.value).toBeNull();
      expect(r.diags.length).toBeGreaterThan(0);
      expect(r.diags.every((d) => d.level === 'error')).toBe(true);
    }
    expect(codesOf(parseSceneJson('{"shots": [', schemas).diags)).toEqual(['L1_JSON']);
    expect(codesOf(parseSceneJson('', schemas).diags)).toEqual(['L1_EMPTY']);
    expect(codesOf(parseSceneJson('   \n', schemas).diags)).toEqual(['L1_EMPTY']);
    expect(codesOf(parseSceneJson('"a string"', schemas).diags)).toEqual(['L1_TYPE']);
  });

  it('normalizes id case and whitespace before zod and says what it changed', () => {
    const body = scene();
    body.shots[0]!.layout.template = ' TPL.Bullets ';
    (body.shots[0]!.layout.slots!.items as { text: string; icon: string }[])[0]!.icon = 'ICON.Lucide.Landmark';
    body.shots[0]!.camera.move = 'CAM.Drift';
    body.shots[0]!.beats[0]!.at = 'A1' as 'a1';
    body.shots[0]!.beats[0]!.sync = 'LEAD' as 'lead';
    const { value, diags } = parseSceneJson(asText(body), schemas);
    expect(value).toEqual(scene());
    expect(diags).toHaveLength(1);
    expect(diags[0]).toMatchObject({ level: 'info', code: 'L1_ID_NORMALIZED', path: 'shots[0].layout.template' });
    expect(diags[0]?.msg).toContain('normalized 5 ids');
    expect(diags[0]?.msg).toContain('" TPL.Bullets " -> "tpl.bullets"');
  });

  it('lower-cases cast references and snaps near-miss catalog ids to the unique nearest one', () => {
    const body = scene();
    body.shots[0]!.lines[0]!.speaker = 'NARR';
    (body.shots[0]!.layout.slots!.items as { text: string; icon: string }[])[1]!.icon = 'icon.lucide.userz'; // one edit away from users
    body.shots[0]!.camera.move = 'cam.drfit';
    const { value, diags } = parseSceneJson(asText(body), schemas);
    expect(value).toEqual(scene());
    expect(diags[0]?.msg).toMatch(/"icon\.lucide\.userz" -> "icon\.lucide\.users"/);
  });

  it('moves pauses and holds that are not allowed to the nearest allowed value', () => {
    const body = scene();
    body.shots[0]!.lines[0]!.pause_after_ms = 300 as 250;
    body.shots[0]!.lines[1]!.pause_after_ms = 1000 as 800; // equally far from 800 and 1200: the longer pause wins
    body.shots[0]!.hold_ms = 1400 as 1000;
    const { value, diags } = parseSceneJson(asText(body), schemas);
    expect(value?.shots[0]?.lines[0]?.pause_after_ms).toBe(250);
    expect(value?.shots[0]?.lines[1]?.pause_after_ms).toBe(1200);
    expect(value?.shots[0]?.hold_ms).toBe(1000);
    expect(diags.map((d) => d.code)).toEqual(['L1_VALUE_CLAMPED']);
  });

  it('turns an unknown id that has no close neighbour into L2_UNKNOWN_ID with the nearest ids', () => {
    const body = scene();
    body.shots[0]!.layout.template = 'tpl.completely_different';
    const { value, diags } = parseSceneJson(asText(body), schemas);
    expect(value).toBeNull();
    expect(diags).toHaveLength(1);
    expect(diags[0]).toMatchObject({ level: 'error', code: 'L2_UNKNOWN_ID', path: 'shots[0].layout.template' });
    expect(diags[0]?.msg).toBe('unknown template "tpl.completely_different"');
    expect(diags[0]?.allowed).toHaveLength(schemas.vocab.template.length);
    expect(diags[0]?.allowed).toContain('tpl.bullets');
  });

  it('lists at most 20 allowed ids, nearest first, for a long vocabulary', () => {
    const body = scene();
    (body.shots[0]!.layout.slots!.items as { text: string; icon: string }[])[0]!.icon = 'icon.lucide.zzzzzzzzzz';
    const { diags } = parseSceneJson(asText(body), schemas);
    expect(diags[0]?.code).toBe('L2_UNKNOWN_ID');
    expect(diags[0]?.path).toBe('shots[0].layout.slots.items[0].icon');
    expect(diags[0]?.allowed).toHaveLength(20);
  });

  it('reports a missing field, a wrong type, an unknown key and an unknown act each with its path', () => {
    const body = scene() as unknown as { shots: Record<string, unknown>[] };
    delete body.shots[0]!.hold_ms;
    (body.shots[0]!.camera as Record<string, unknown>).zoom = 2;
    body.shots[0]!.lines = 'none';
    ((body.shots[0]!.beats as Record<string, unknown>[])[0] as Record<string, unknown>).act = 'explode';
    const { value, diags } = parseSceneJson(asText(body), schemas);
    expect(value).toBeNull();
    const byCode = Object.fromEntries(diags.map((d) => [d.code, d]));
    expect(byCode.L1_MISSING).toMatchObject({ path: 'shots[0].hold_ms', msg: 'missing required field "hold_ms"' });
    expect(byCode.L1_UNKNOWN_KEY).toMatchObject({ path: 'shots[0].camera' });
    expect(byCode.L1_TYPE).toMatchObject({ path: 'shots[0].lines', msg: 'shots[0].lines: expected array, got string' });
    expect(byCode.L1_UNION).toMatchObject({ path: 'shots[0].beats[0].act' });
    expect(byCode.L1_UNION?.allowed).toEqual(expect.arrayContaining(schemas.vocab.acts));
  });

  it('reports a shot list that is empty', () => {
    const { value, diags } = parseSceneJson('{"shots": []}', schemas);
    expect(value).toBeNull();
    expect(diags[0]).toMatchObject({ code: 'L1_TOO_FEW', path: 'shots', msg: 'shots: needs at least 1 item' });
  });

  it('reports a pause that cannot be moved (a string) and a missing discriminator', () => {
    const body = scene() as unknown as { shots: { lines: Record<string, unknown>[]; layout: Record<string, unknown> }[] };
    body.shots[0]!.lines[0]!.pause_after_ms = 'long';
    delete body.shots[0]!.layout.template;
    const { diags } = parseSceneJson(asText(body), schemas);
    expect(diags.find((d) => d.path === 'shots[0].layout.template')?.code).toBe('L1_MISSING');
    const pause = diags.find((d) => d.path === 'shots[0].lines[0].pause_after_ms');
    expect(pause?.code).toBe('L1_ENUM');
    expect([...(pause?.allowed ?? [])].sort()).toEqual(['0', '1200', '250', '500', '800']);
  });

  it('caps the number of findings it reports', () => {
    const body = { shots: Array.from({ length: 80 }, () => ({})) };
    expect(parseSceneJson(asText(body), schemas).diags.length).toBeLessThanOrEqual(40);
  });

  it('has findings that read well in a repair prompt', () => {
    const body = scene();
    body.shots[0]!.camera.move = 'cam.nowhere_near_anything';
    const { diags } = parseSceneJson(asText(body), schemas);
    expect(formatRepairErrors(diags)).toBe(`[E2 shots[0].camera.move] unknown camera move "cam.nowhere_near_anything"; allowed: ${diags[0]?.allowed?.join(', ')}`);
  });
});

describe('parseScriptJson', () => {
  it.each([
    ['the explainer golden', golden],
    ['the gallery golden', gallery],
  ])('parses the script of %s exactly', (_name, sb) => {
    const wire = wireOf(sb).script;
    const { value, diags } = parseScriptJson(asText(wire), schemas);
    expect(diags).toEqual([]);
    expect(value).toEqual(wire);
  });

  it('roots every finding at "script" and names the scene by position', () => {
    const s = script();
    s.scenes[2]!.bg = 'bg.nowhere_at_all_zzz';
    s.palette = 'pal.completely_unknown';
    const { value, diags } = parseScriptJson(asText(s), schemas);
    expect(value).toBeNull();
    expect(diags.find((d) => d.path === 'script.scenes[2].bg')).toMatchObject({ code: 'L2_UNKNOWN_ID', scene: 's3', ref: 's3' });
    expect(diags.find((d) => d.path === 'script.palette')).toMatchObject({ code: 'L2_UNKNOWN_ID' });
    expect(diags.find((d) => d.path === 'script.palette')?.scene).toBeUndefined();
  });

  it('normalizes ids and cast references, and clamps pauses', () => {
    const s = script();
    s.scenes[0]!.bg = 'BG.Paper';
    s.palette = 'PAL.PAPER';
    s.cast[0]!.id = 'Narr';
    s.scenes[0]!.lines[0]!.speaker = 'NARR';
    s.scenes[0]!.lines[0]!.pause_after_ms = 520 as 500;
    const { value, diags } = parseScriptJson(asText(s), schemas);
    expect(value?.scenes[0]?.bg).toBe('bg.paper');
    expect(value?.palette).toBe('pal.paper');
    expect(value?.cast[0]?.id).toBe('narr');
    expect(value?.scenes[0]?.lines[0]?.speaker).toBe('narr');
    expect(value?.scenes[0]?.lines[0]?.pause_after_ms).toBe(500);
    expect(diags.map((d) => d.code).sort()).toEqual(['L1_ID_NORMALIZED', 'L1_VALUE_CLAMPED']);
  });

  it('rejects a script with no cast or no scenes', () => {
    const s = script();
    s.cast = [];
    s.scenes = [];
    const { value, diags } = parseScriptJson(asText(s), schemas);
    expect(value).toBeNull();
    expect(diags.map((d) => [d.code, d.path])).toEqual([
      ['L1_TOO_FEW', 'script.cast'],
      ['L1_TOO_FEW', 'script.scenes'],
    ]);
  });

  it('accepts a model that returns every field with sentinel values', () => {
    const s = script();
    s.logline = '';
    s.scenes[0]!.visual_idea = '';
    expect(parseScriptJson(asText(s), schemas).value).toEqual(s);
  });
});
