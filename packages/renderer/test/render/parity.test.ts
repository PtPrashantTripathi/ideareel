import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { settledFrame } from '../../src/engine/settled.ts';
import { renderSettledStills } from '../../src/node/stills.ts';
import { sampleTimeline } from '../../src/sample.ts';

// PARITY: one timeline, two formats. Time is format-independent (the same settled frames, the same beats), only geometry differs,
// and neither format may overflow or collide. Needs Chrome: run with `pnpm test:render` outside the sandbox.

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', '..', '..');
const pngSize = (file: string): { width: number; height: number } => {
  const b = readFileSync(file);
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
};

describe('landscape / portrait parity', () => {
  it('renders every shot in both formats with the same frames, the right sizes and no layout issues', async () => {
    const timeline = sampleTimeline();
    const outDir = mkdtempSync(path.join(tmpdir(), 'ideareel-parity-'));
    const { stills, issues } = await renderSettledStills({ repoRoot, timeline, formats: ['landscape', 'portrait'], outDir, scale: 0.5 });

    expect(issues).toEqual([]);
    const shots = timeline.scenes.flatMap((s, si) => s.shots.map((sh, hi) => ({ id: sh.id, frame: settledFrame(timeline, si, hi) })));
    for (const shot of shots) {
      const landscape = stills.find((s) => s.shotId === shot.id && s.format === 'landscape');
      const portrait = stills.find((s) => s.shotId === shot.id && s.format === 'portrait');
      expect(landscape?.frame, `${shot.id} landscape frame`).toBe(shot.frame);
      expect(portrait?.frame, `${shot.id} portrait frame`).toBe(shot.frame); // identical timing in both formats
      expect(pngSize(landscape!.file)).toEqual({ width: 960, height: 540 });
      expect(pngSize(portrait!.file)).toEqual({ width: 540, height: 960 });
    }
    expect(stills).toHaveLength(shots.length * 2);
  });
});
