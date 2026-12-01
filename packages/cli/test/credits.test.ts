import { catalogView, creditsText, loadCatalog } from '@ideareel/catalog';
import { sampleTimeline } from '@ideareel/renderer';
import { describe, expect, it } from 'vitest';
import { usedAssetIds } from '../src/credits.ts';

const view = catalogView(loadCatalog());

describe('usedAssetIds', () => {
  it('collects what the timeline uses, drops what the catalog does not know, and is sorted and unique', () => {
    const t = sampleTimeline();
    t.scenes[1]!.shots[0]!.beats.push({ frame: 130, act: 'sfx', ref: 'sfx.pop', src: 'word' });
    t.scenes[1]!.shots[0]!.beats.push({ frame: 131, act: 'sfx', ref: 'sfx.not_in_the_catalog', src: 'word' });
    const ids = usedAssetIds(t, ['voice.narrator_f', 'voice.narrator_f'], view);
    expect(ids).toEqual([...new Set(ids)].sort());
    for (const expected of ['bg.paper', 'bg.grid', 'tpl.title', 'tpl.bullets', 'tr.fade', 'cam.hold', 'cam.drift', 'icon.lucide.lightbulb', 'icon.lucide.rocket', 'voice.narrator_f', 'font.inter']) {
      expect(ids, expected).toContain(expected);
    }
    expect(ids).toContain('sfx.pop');
    expect(ids).not.toContain('sfx.not_in_the_catalog');
    expect(ids).not.toContain('none');
  });

  it('lists music and sfx from the audio plan', () => {
    const t = sampleTimeline();
    const [music] = view.ids('music');
    const [sfx] = view.ids('sfx');
    t.audio.music.push({ asset: music!, file: 'x.wav', from: 0, to: 240, gainDb: 0, loop: 'none', xfadeFrames: 0, fadeInFrames: 0, fadeOutFrames: 0, duck: true });
    t.audio.sfx.push({ asset: sfx!, file: 'y.wav', offset: 0, gainDb: 0, src: 'beat' });
    const ids = usedAssetIds(t, [], view);
    expect(ids).toContain(music);
    expect(ids).toContain(sfx);
  });
});

describe('credits.txt', () => {
  it('credits the fonts (third-party, OFL) and nothing that was not used', () => {
    const text = creditsText(view, usedAssetIds(sampleTimeline(), ['voice.narrator_f'], view));
    expect(text).toContain('Third-party assets used in this video');
    expect(text).toMatch(/Inter/);
    expect(text).not.toMatch(/Kokoro/); // the voice manifest is only credited when the voice is actually a third-party model
  });
});

describe('sourcesText', () => {
  it('credits the original reporting with author, publisher, date and link', async () => {
    const { sourcesText } = await import('../src/credits.ts');
    const text = sourcesText([{ title: 'A headline', publisher: 'VICE', author: 'Ashley Fike', date: 'May 28, 2026', url: 'https://example.com/a' }]);
    expect(text).toContain('"A headline" by Ashley Fike, VICE (May 28, 2026): https://example.com/a');
    expect(text.endsWith('\n\n')).toBe(true);
  });

  it('is empty when a video has no sources', async () => {
    const { sourcesText } = await import('../src/credits.ts');
    expect(sourcesText(undefined)).toBe('');
    expect(sourcesText([])).toBe('');
  });
});
