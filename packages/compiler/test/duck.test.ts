import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { buildDuck, duckAt, DEFAULT_COMPILER_CONFIG } from '../src/index.ts';

const duck = DEFAULT_COMPILER_CONFIG.duck;

describe('buildDuck', () => {
  it('is flat 0 dB from frame 0 to the end when nobody speaks', () => {
    expect(buildDuck([], 400)).toEqual([
      [0, 0],
      [400, 0],
    ]);
  });

  it('ramps down 5 frames before a span, holds -8 dB, releases over 12 frames', () => {
    expect(buildDuck([{ from: 100, to: 200 }], 400)).toEqual([
      [0, 0],
      [95, 0],
      [100, -8],
      [200, -8],
      [212, 0],
      [400, 0],
    ]);
  });

  it('merges spans closer than 24 frames into one ducked stretch (no pumping between sentences)', () => {
    const points = buildDuck(
      [
        { from: 100, to: 150 },
        { from: 173, to: 220 }, // gap 23 < 24
      ],
      400,
    );
    expect(points).toEqual([
      [0, 0],
      [95, 0],
      [100, -8],
      [220, -8],
      [232, 0],
      [400, 0],
    ]);
  });

  it('keeps spans 24 or more frames apart separate, and their ramps never overlap', () => {
    const points = buildDuck(
      [
        { from: 100, to: 150 },
        { from: 174, to: 220 }, // gap 24: not merged
      ],
      400,
    );
    expect(points).toEqual([
      [0, 0],
      [95, 0],
      [100, -8],
      [150, -8],
      [162, 0],
      [169, 0],
      [174, -8],
      [220, -8],
      [232, 0],
      [400, 0],
    ]);
  });

  it('sorts and merges unsorted or overlapping spans', () => {
    const a = buildDuck(
      [
        { from: 300, to: 340 },
        { from: 100, to: 250 },
        { from: 120, to: 160 },
      ],
      500,
    );
    expect(a).toEqual(
      buildDuck(
        [
          { from: 100, to: 250 },
          { from: 300, to: 340 },
        ],
        500,
      ),
    );
    // [120,160] sits inside [100,250]; [300,340] is 50 frames later, so it stays a separate stretch
    expect(a.filter(([, db]) => db === -8).map(([f]) => f)).toEqual([100, 250, 300, 340]);
  });

  it('truncates (not flattens) a ramp that would start before frame 0 or end after the last frame', () => {
    const start = buildDuck([{ from: 0, to: 50 }], 200);
    expect(start[0]).toEqual([0, -8]); // speech from frame 0: already fully ducked
    const early = buildDuck([{ from: 2, to: 50 }], 200);
    expect(early[0]?.[0]).toBe(0);
    expect(early[0]?.[1]).toBeCloseTo(-8 * (3 / 5), 5); // 3 of the 5 ramp frames remain

    const end = buildDuck([{ from: 50, to: 100 }], 100);
    expect(end.at(-1)).toEqual([100, -8]); // narration to the very end stays ducked
    const late = buildDuck([{ from: 50, to: 95 }], 100);
    expect(late.at(-1)?.[0]).toBe(100);
    expect(late.at(-1)?.[1]).toBeCloseTo(-8 * (1 - 5 / 12), 5);
  });

  it('honours a custom depth, pre-roll and release', () => {
    const points = buildDuck([{ from: 50, to: 80 }], 200, { depthDb: -6, preFrames: 3, releaseFrames: 8, mergeFrames: 10 });
    expect(points).toEqual([
      [0, 0],
      [47, 0],
      [50, -6],
      [80, -6],
      [88, 0],
      [200, 0],
    ]);
  });

  it('ignores empty spans and spans outside the video', () => {
    expect(buildDuck([{ from: 50, to: 50 }], 100)).toEqual([
      [0, 0],
      [100, 0],
    ]);
    expect(buildDuck([{ from: 500, to: 600 }], 100)).toEqual([
      [0, 0],
      [100, 0],
    ]);
  });

  it('handles a zero-length video', () => {
    expect(buildDuck([], 0)).toEqual([[0, 0]]);
  });

  it('properties: strictly increasing frames, dB within [-8, 0], exactly -8 inside every span, 0 far from speech', () => {
    const spansArb = fc.array(fc.record({ from: fc.integer({ min: 0, max: 900 }), len: fc.integer({ min: 1, max: 120 }) }), { maxLength: 8 });
    fc.assert(
      fc.property(spansArb, fc.integer({ min: 900, max: 1100 }), (raw, total) => {
        const spans = raw.map((s) => ({ from: s.from, to: Math.min(total, s.from + s.len) })).filter((s) => s.to > s.from);
        const points = buildDuck(spans, total);
        expect(points[0]?.[0]).toBe(0);
        expect(points.at(-1)?.[0]).toBe(total);
        points.forEach(([f, db], i) => {
          expect(Number.isInteger(f)).toBe(true);
          expect(db).toBeLessThanOrEqual(0);
          expect(db).toBeGreaterThanOrEqual(-8);
          if (i > 0) expect(f).toBeGreaterThan((points[i - 1] as [number, number])[0]);
        });
        for (const s of spans) for (let f = s.from; f < s.to; f++) expect(duckAt(points, f)).toBeCloseTo(-8, 6);
        // spans closer than 24 frames are one ducked stretch, so "far from speech" is measured against the merged stretches
        const merged: { from: number; to: number }[] = [];
        for (const s of [...spans].sort((a, b) => a.from - b.from)) {
          const last = merged.at(-1);
          if (last && s.from - last.to < duck.mergeFrames) last.to = Math.max(last.to, s.to);
          else merged.push({ ...s });
        }
        for (let f = 0; f <= total; f++) {
          if (merged.every((s) => f <= s.from - duck.preFrames || f >= s.to + duck.releaseFrames)) expect(duckAt(points, f)).toBeCloseTo(0, 6);
        }
      }),
      { numRuns: 150 },
    );
  });
});

describe('duckAt', () => {
  const points: [number, number][] = [
    [0, 0],
    [10, -8],
    [20, -8],
    [30, 0],
  ];
  it('interpolates linearly in dB between breakpoints and holds the end values outside', () => {
    expect(duckAt(points, 5)).toBeCloseTo(-4, 9);
    expect(duckAt(points, 15)).toBe(-8);
    expect(duckAt(points, 25)).toBeCloseTo(-4, 9);
    expect(duckAt(points, -3)).toBe(0);
    expect(duckAt(points, 99)).toBe(0);
    expect(duckAt([], 5)).toBe(0);
  });
});
