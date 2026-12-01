import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FakeTts, synthesizeLine } from '../packages/audio/src/index.ts';
import { catalogView, loadCatalog } from '../packages/catalog/src/index.ts';
import { compileTimeline } from '../packages/compiler/src/index.ts';
import { ResolvedTimelineSchema, type Storyboard, type UtteranceFacts } from '../packages/contracts/src/index.ts';
import { validateStoryboard } from '../packages/contracts/src/validate.ts';
import { renderSettledStills } from '../packages/renderer/src/node/stills.ts';
import { describe, expect, it } from 'vitest';

// Every catalog template in both formats, through the real pipeline minus the voice: the gallery storyboard (all six templates) is voiced with the
// deterministic fake engine, compiled, and the settled frame of every shot is rendered in 16:9 and 9:16 with overflow detection. A template
// whose text does not fit, or a renderer that cannot draw something the catalog offers, fails here before it fails inside a video.
// Lives in tools/ because it crosses package boundaries on purpose. Needs Chrome: run with `pnpm test:render` outside the sandbox.

const repoRoot = path.resolve(import.meta.dirname, '..');

describe('gallery storyboard, every template, both formats', () => {
  it('compiles and renders without a single layout issue', async () => {
    const view = catalogView(loadCatalog());
    const raw = JSON.parse(readFileSync(path.join(repoRoot, 'fixtures', 'golden', 'gallery', 'storyboard.json'), 'utf8')) as unknown;
    const validated = validateStoryboard(raw, view);
    expect(validated.diags.filter((d) => d.level === 'error')).toEqual([]);
    const storyboard = validated.storyboard as Storyboard;

    const cacheDir = mkdtempSync(path.join(tmpdir(), 'ideareel-gallery-cache-'));
    const facts: Record<string, UtteranceFacts> = {};
    const voices = new Map(storyboard.cast.map((c) => [c.id, c.voice]));
    for (const scene of storyboard.scenes) {
      for (const shot of scene.shots) {
        for (const line of shot.lines) {
          facts[line.id] = await synthesizeLine({ engine: new FakeTts(), text: line.text, voice: view.voice(voices.get(line.speaker) as string), seed: 'gallery', cacheDir });
        }
      }
    }

    const { timeline: compiled, diags } = compileTimeline({ storyboard, facts, catalog: view });
    expect(diags.filter((d) => d.level === 'error')).toEqual([]);
    const timeline = ResolvedTimelineSchema.parse(compiled);

    const templates = new Set(timeline.scenes.flatMap((s) => s.shots.map((sh) => sh.template)));
    expect([...templates].sort()).toEqual(view.ids('template')); // the gallery really covers every template in the catalog

    const outDir = mkdtempSync(path.join(tmpdir(), 'ideareel-gallery-stills-'));
    const { stills, issues } = await renderSettledStills({ repoRoot, timeline, formats: ['landscape', 'portrait'], outDir, scale: 0.5 });
    expect(issues).toEqual([]);
    expect(stills).toHaveLength(timeline.scenes.reduce((n, s) => n + s.shots.length, 0) * 2);
  });
});
