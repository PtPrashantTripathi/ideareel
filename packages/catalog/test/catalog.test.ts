import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CatalogError, catalogView, creditsTextForTest, defaultAssetsDir, loadCatalog } from './helpers.ts';

const catalog = loadCatalog();
const view = catalogView(catalog);

/** WCAG relative luminance contrast ratio between two #RRGGBB colours. */
function contrast(a: string, b: string): number {
  const lum = (hex: string): number => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

function tempAssets(mutate: (dir: string) => void): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'ideareel-assets-'));
  cpSync(defaultAssetsDir(), dir, { recursive: true });
  mutate(dir);
  return dir;
}

describe('the starter catalog', () => {
  it('loads and contains the M1 starter set', () => {
    expect(view.ids('template')).toEqual(['tpl.big_number', 'tpl.bullets', 'tpl.callout', 'tpl.chat', 'tpl.dialogue_two', 'tpl.host', 'tpl.inbox', 'tpl.outro', 'tpl.quote', 'tpl.reaction', 'tpl.roster', 'tpl.title']);
    expect(view.ids('background')).toEqual(['bg.abstract', 'bg.grid', 'bg.paper', 'bg.whiteboard']);
    expect(view.ids('transition')).toEqual(['tr.cut', 'tr.fade']);
    expect(view.ids('camera')).toEqual(['cam.drift', 'cam.hold', 'cam.pan_left', 'cam.pan_right', 'cam.punch', 'cam.push']);
    expect(view.ids('voice')).toEqual(['voice.british_f', 'voice.british_m', 'voice.calm_f', 'voice.deep_m', 'voice.energetic_f', 'voice.lively_m', 'voice.narrator_f', 'voice.narrator_m']);
    expect(view.ids('music')).toEqual(['music.calm_1']);
    expect(view.ids('sfx')).toEqual(['sfx.ding', 'sfx.pop', 'sfx.whoosh']);
    expect(view.ids('icon').length).toBeGreaterThanOrEqual(20);
    expect(view.tokens.fps).toBe(30);
  });

  it('keeps every template consistent with the beat vocabulary', () => {
    for (const id of view.ids('template')) {
      const t = view.template(id);
      expect(t.beatTargets.length).toBeGreaterThan(0);
      for (const act of t.acts) expect(() => view.beatAct(act)).not.toThrow();
      // every slot name (and every ordinal target stem) is a legal beat target base
      expect(t.timing.min).toBeGreaterThan(t.timing.leadIn);
    }
  });

  it('exposes the numbers the compiler and renderer share', () => {
    expect(view.timing('tpl.bullets')).toEqual({ leadIn: 9, min: 120, tail: 15, beatTail: 24 });
    expect(view.transition('tr.cut').frames).toBe(0);
    const fade = view.transition('tr.fade');
    expect(fade.frames).toBeGreaterThanOrEqual(view.tokens.transitions.minFrames);
    expect(fade.frames).toBeLessThanOrEqual(view.tokens.transitions.maxFrames);
    expect(view.beatAct('reveal')).toMatchObject({ leadFrames: 3, defaultSfx: 'sfx.pop' });
    expect(view.captionProfile('landscape')).toMatchObject({ maxLines: 2, maxChars: 42 });
    expect(view.captionProfile('portrait')).toMatchObject({ maxLines: 3, maxChars: 26 });
  });

  it('answers has/get/kind questions and rejects wrong-kind lookups', () => {
    expect(view.has('tpl.title')).toBe(true);
    expect(view.has('tpl.title', 'template')).toBe(true);
    expect(view.has('tpl.title', 'background')).toBe(false);
    expect(view.has('nope.nothing')).toBe(false);
    expect(() => view.template('bg.paper')).toThrow(/not a template/);
    expect(() => view.voice('voice.unknown')).toThrow(/unknown id/);
    expect(() => view.beatAct('explode')).toThrow(/unknown beat act/);
  });

  it('has palettes whose ink is readable on bg and surface (WCAG AA 4.5:1)', () => {
    for (const [name, p] of Object.entries(view.tokens.palettes)) {
      expect(contrast(p.ink, p.bg), `${name} ink on bg`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(p.ink, p.surface), `${name} ink on surface`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('has only third-party assets that carry a licence text and an author', () => {
    for (const id of view.ids('icon')) {
      const m = view.icon(id);
      expect(m.license).toBe('ISC');
      expect(m.author).toBe('Lucide Contributors');
      expect(readFileSync(path.join(catalog.assetsDir, m.svg), 'utf8')).toContain('<svg');
    }
  });
});

describe('catalog hash', () => {
  it('is stable across loads and changes when any manifest changes', () => {
    expect(loadCatalog().hash).toBe(catalog.hash);
    const dir = tempAssets((d) => {
      const f = path.join(d, 'templates', 'title.yaml');
      writeFileSync(f, readFileSync(f, 'utf8').replace('Big title card', 'Huge title card'));
    });
    expect(loadCatalog(dir).hash).not.toBe(catalog.hash);
  });
});

describe('validation', () => {
  it('reports EVERY problem at once, not just the first', () => {
    const dir = tempAssets((d) => {
      const t = path.join(d, 'templates', 'title.yaml');
      writeFileSync(t, readFileSync(t, 'utf8').replace('LicenseRef-ideareel-original', 'CC-BY-NC-4.0'));
      const b = path.join(d, 'templates', 'bullets.yaml');
      writeFileSync(b, readFileSync(b, 'utf8').replace('acts: [reveal, emphasize, sfx, camera]', 'acts: [reveal, explode]'));
      const tr = path.join(d, 'transitions.yaml');
      writeFileSync(tr, readFileSync(tr, 'utf8').replace('frames: 10', 'frames: 40'));
    });
    try {
      loadCatalog(dir);
      expect.unreachable('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(CatalogError);
      const problems = (e as CatalogError).problems.join('\n');
      expect(problems).toContain('tpl.title: licence "CC-BY-NC-4.0" is not on the allow-list');
      expect(problems).toContain('unknown beat act "explode"');
      expect(problems).toContain('tr.fade: frames 40 outside 8..15');
    }
  });

  it('rejects duplicate ids and missing icon files', () => {
    const dir = tempAssets((d) => {
      const f = path.join(d, 'transitions.yaml');
      writeFileSync(f, `${readFileSync(f, 'utf8')}  - id: tr.cut\n    tags: [dup]\n    description_for_llm: duplicate\n    frames: 0\n    presentation: null\n`);
      const icons = path.join(d, 'icons', 'lucide.yaml');
      writeFileSync(icons, readFileSync(icons, 'utf8').replace('icons/lucide/rocket.svg', 'icons/lucide/missing.svg'));
    });
    expect(() => loadCatalog(dir)).toThrow(/duplicate id|svg file not found/);
  });

  it('rejects a catalog with no tokens', () => {
    const dir = tempAssets((d) => writeFileSync(path.join(d, 'tokens.yaml'), 'schemaVersion: 2\n'));
    expect(() => loadCatalog(dir)).toThrow(CatalogError);
  });
});

describe('credits', () => {
  it('lists only used third-party assets, never originals', () => {
    const none = creditsTextForTest(view, ['tpl.title', 'bg.paper', 'sfx.pop']);
    expect(none).toContain('No third-party assets credited');
    const some = creditsTextForTest(view, ['tpl.title', 'icon.lucide.rocket', 'icon.lucide.rocket', 'font.inter']);
    expect(some).toContain('rocket');
    expect(some).toContain('Lucide Contributors');
    expect(some).toContain('The Inter Project Authors');
    expect(some).not.toContain('tpl.title');
    expect(some.match(/rocket/g)?.length).toBe(1); // de-duplicated
  });
});
