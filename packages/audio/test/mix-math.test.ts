import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { SPF } from '@ideareel/contracts';
import {
  MUSIC_STEM_TARGET_DB,
  SFX_PEAK_TARGET_DB,
  applyGains,
  applyLinearFades,
  clampDb,
  dbToGain,
  duckDbAt,
  duckGains,
  fadeGain,
  loopSource,
  musicNormalizeGainDb,
  rmsDb,
  sfxNormalizeGainDb,
  type DuckPoint,
} from '../src/index.ts';

const db = (gain: number): number => 20 * Math.log10(gain);

describe('duck envelope', () => {
  // speech from frame 15 to 40: 0 dB, 5-frame ramp to -8, hold, 12-frame release
  const POINTS: DuckPoint[] = [
    [0, 0],
    [10, 0],
    [15, -8],
    [40, -8],
    [52, 0],
    [60, 0],
  ];

  it('interpolates linearly in dB between breakpoints', () => {
    expect(duckDbAt(POINTS, 0)).toBe(0);
    expect(duckDbAt(POINTS, 10)).toBe(0);
    expect(duckDbAt(POINTS, 12.5)).toBeCloseTo(-4, 10);
    expect(duckDbAt(POINTS, 15)).toBe(-8);
    expect(duckDbAt(POINTS, 30)).toBe(-8);
    expect(duckDbAt(POINTS, 46)).toBeCloseTo(-4, 10);
    expect(duckDbAt(POINTS, 55)).toBe(0);
  });

  it('holds the first value before the first point and the last value after the last', () => {
    expect(duckDbAt([[10, -6], [20, -2]], 0)).toBe(-6);
    expect(duckDbAt([[10, -6], [20, -2]], 99)).toBe(-2);
    expect(duckDbAt([], 5)).toBe(0);
  });

  it('turns breakpoints into one linear gain per sample', () => {
    const gains = duckGains(POINTS, 60 * SPF);
    expect(gains).toHaveLength(60 * SPF);
    expect(gains[0]).toBe(1);
    expect(gains[10 * SPF - 1]).toBe(1);
    expect(db(gains[15 * SPF] as number)).toBeCloseTo(-8, 4); // exactly at the breakpoint
    expect(db(gains[30 * SPF] as number)).toBeCloseTo(-8, 4);
    expect(db(gains[Math.round(12.5 * SPF)] as number)).toBeCloseTo(-4, 3); // mid-ramp, linear in dB
    expect(db(gains[Math.round(46 * SPF)] as number)).toBeCloseTo(-4, 3);
    expect(gains[52 * SPF]).toBe(1);
    expect(gains[60 * SPF - 1]).toBe(1);
  });

  it('is -8 dB under speech and 0 dB far from it', () => {
    const gains = duckGains(POINTS, 60 * SPF);
    const speech = gains.subarray(15 * SPF, 40 * SPF);
    expect(Math.max(...speech)).toBeCloseTo(dbToGain(-8), 6);
    expect(Math.min(...speech)).toBeCloseTo(dbToGain(-8), 6);
    expect(Math.max(...gains.subarray(0, 10 * SPF))).toBe(1);
    expect(Math.min(...gains.subarray(0, 10 * SPF))).toBe(1);
  });

  it('truncates at the stem end and extends with the last value', () => {
    expect(duckGains(POINTS, 20 * SPF)).toHaveLength(20 * SPF);
    const longer = duckGains([[0, 0], [5, -8]], 10 * SPF);
    expect(db(longer[9 * SPF] as number)).toBeCloseTo(-8, 4);
    expect(duckGains([], 100)).toEqual(new Float32Array(100).fill(1));
  });

  it('a repeated frame is a step: the later value applies from that frame', () => {
    const gains = duckGains([[0, 0], [10, 0], [10, -6], [20, -6]], 20 * SPF);
    expect(gains[10 * SPF - 1]).toBe(1);
    expect(db(gains[10 * SPF] as number)).toBeCloseTo(-6, 4);
  });

  it('rejects unsorted points, positive dB and fractional frames', () => {
    expect(() => duckGains([[10, 0], [5, 0]], 100)).toThrow(/sorted/);
    expect(() => duckGains([[0, 3]], 100)).toThrow(/<= 0/);
    expect(() => duckGains([[1.5, 0]], 100)).toThrow(/integer/);
  });

  it('applyGains multiplies interleaved channels together from an offset', () => {
    const stereo = Float32Array.from([1, 10, 1, 10, 1, 10]);
    applyGains(stereo, 2, Float32Array.from([1, 0.5, 0.25]), 0);
    expect(Array.from(stereo)).toEqual([1, 10, 0.5, 5, 0.25, 2.5]);
    const mono = new Float32Array(4).fill(1);
    applyGains(mono, 1, Float32Array.from([0.5, 0.25]), 1); // envelope shorter than the signal: the rest is untouched
    expect(Array.from(mono)).toEqual([0.25, 1, 1, 1]);
  });

  it('property: gains stay between the deepest duck and unity, and hit every breakpoint exactly', () => {
    const points = fc
      .array(fc.tuple(fc.integer({ min: 1, max: 6 }), fc.integer({ min: -24, max: 0 })), { minLength: 1, maxLength: 12 })
      .map((steps) => {
        let frame = 0;
        return steps.map(([gap, dB]): DuckPoint => [(frame += gap), dB]);
      });
    fc.assert(
      fc.property(points, (pts) => {
        const total = ((pts[pts.length - 1] as DuckPoint)[0] + 3) * SPF;
        const gains = duckGains(pts, total);
        const deepest = Math.min(...pts.map((p) => p[1]));
        let lo = Infinity;
        let hi = 0;
        for (const g of gains) {
          if (g < lo) lo = g;
          if (g > hi) hi = g;
        }
        expect(hi).toBeLessThanOrEqual(1);
        expect(lo).toBeGreaterThanOrEqual(dbToGain(deepest) - 1e-6);
        for (const [frame, dB] of pts) expect(db(gains[frame * SPF] as number)).toBeCloseTo(dB, 3);
      }),
      { numRuns: 60 },
    );
  });
});

describe('fades', () => {
  it('has the SP3 shape: first sample of a fade-in and last of a fade-out are exactly 0', () => {
    const x = new Float32Array(100).fill(1);
    applyLinearFades(x, 1, 10, 20);
    expect(x[0]).toBe(0);
    expect(x[5]).toBeCloseTo(0.5);
    expect(x[9]).toBeCloseTo(0.9);
    expect(x[10]).toBe(1);
    expect(x[79]).toBe(1);
    expect(x[80]).toBeCloseTo(0.95); // 19 frames before the end -> 19/20
    expect(x[99]).toBe(0);
    expect(x[90]).toBeCloseTo(0.45);
  });

  it('keeps channels of one frame in step and fades both edges of a stereo clip', () => {
    const x = new Float32Array(2 * 8).fill(1);
    applyLinearFades(x, 2, 4, 4);
    for (let f = 0; f < 8; f++) expect(x[2 * f]).toBe(x[2 * f + 1]);
    expect(x[0]).toBe(0);
    expect(x[2 * 7]).toBe(0);
    expect(x[2 * 4]).toBeCloseTo(0.75); // frame 4 is 3 frames before the end -> 3/4
  });

  it('cuts fades longer than the clip and multiplies overlapping fades', () => {
    const x = new Float32Array(4).fill(1);
    applyLinearFades(x, 1, 100, 100);
    expect(x[0]).toBe(0);
    expect(x[3]).toBe(0);
    for (const v of x) expect(v).toBeGreaterThanOrEqual(0);
    applyLinearFades(new Float32Array(0), 1, 5, 5); // empty clip is fine
  });

  it('fadeGain is k / length and 1 beyond the fade', () => {
    expect(fadeGain(0, 10)).toBe(0);
    expect(fadeGain(5, 10)).toBe(0.5);
    expect(fadeGain(10, 10)).toBe(1);
    expect(fadeGain(3, 0)).toBe(1);
  });
});

describe('gain and clamp calculations', () => {
  it('clampDb', () => {
    expect(clampDb(5, -3, 3)).toBe(3);
    expect(clampDb(-5, -3, 3)).toBe(-3);
    expect(clampDb(1, -3, 3)).toBe(1);
  });

  it('music is brought to the -28 dBFS RMS stem target', () => {
    expect(MUSIC_STEM_TARGET_DB).toBe(-28);
    expect(musicNormalizeGainDb(-16)).toBe(-12);
    expect(musicNormalizeGainDb(-40)).toBe(12);
  });

  it('music gain is clamped to +/-18 dB and silence gets none', () => {
    expect(musicNormalizeGainDb(-80)).toBe(18);
    expect(musicNormalizeGainDb(0)).toBe(-18);
    expect(musicNormalizeGainDb(-120)).toBe(0);
  });

  it('SFX peaks are brought to -12 dBFS', () => {
    expect(SFX_PEAK_TARGET_DB).toBe(-12);
    expect(sfxNormalizeGainDb(-3)).toBe(-9);
    expect(sfxNormalizeGainDb(-20)).toBe(8);
    expect(sfxNormalizeGainDb(-120)).toBe(0);
  });
});

describe('music looping', () => {
  const ramp = (frames: number, channels = 1): Float32Array => Float32Array.from({ length: frames * channels }, (_, i) => 1 + Math.floor(i / channels));

  it('none: plays once, then silence', () => {
    expect(Array.from(loopSource(ramp(3), 1, 5, 'none'))).toEqual([1, 2, 3, 0, 0]);
    expect(Array.from(loopSource(ramp(5), 1, 3, 'none'))).toEqual([1, 2, 3]);
  });

  it('seamless: plain repetition, stereo frames stay together', () => {
    expect(Array.from(loopSource(ramp(3), 1, 8, 'seamless'))).toEqual([1, 2, 3, 1, 2, 3, 1, 2]);
    expect(Array.from(loopSource(ramp(2, 2), 2, 5, 'seamless'))).toEqual([1, 1, 2, 2, 1, 1, 2, 2, 1, 1]);
  });

  it('seamless: a whole-cycle sine has no discontinuity at the loop seam', () => {
    const n = 4800;
    const sine = Float32Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * 100 * i) / 48_000));
    const out = loopSource(sine, 1, n * 3, 'seamless');
    const typicalStep = Math.abs((sine[1] as number) - (sine[0] as number)) * 1.01 + 1e-6;
    for (const seam of [n, 2 * n]) expect(Math.abs((out[seam] as number) - (out[seam - 1] as number))).toBeLessThanOrEqual(typicalStep);
  });

  it('xfade: overlaps copies by the crossfade length and keeps power constant through the seam', () => {
    // two uncorrelated "noise" copies: equal-power crossfade keeps RMS steady across the seam
    let state = 12345;
    const rand = (): number => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296) * 2 - 1;
    const n = 48_000;
    const x = 4800;
    const noise = Float32Array.from({ length: n }, () => rand());
    const out = loopSource(noise, 1, 3 * n, 'xfade', x);
    expect(out).toHaveLength(3 * n);
    const hop = n - x;
    const rms = (from: number, to: number): number => Math.sqrt(out.subarray(from, to).reduce((s, v) => s + v * v, 0) / (to - from));
    const steady = rms(hop - 40_000, hop - 20_000);
    const seam = rms(hop, hop + x);
    expect(db(seam / steady)).toBeGreaterThan(-1.5);
    expect(db(seam / steady)).toBeLessThan(1.5);
    // first sample of the overlap: the old tail fades out on cos, the new head fades in on sin (sample centres, hence the +0.5)
    const angle = (Math.PI / 2) * (0.5 / x);
    expect(out[hop]).toBeCloseTo((noise[hop] as number) * Math.cos(angle) + (noise[0] as number) * Math.sin(angle), 5);
  });

  it('xfade: the first sample of the output is the source unchanged, and the length is exact', () => {
    const src = ramp(100);
    const out = loopSource(src, 1, 250, 'xfade', 20);
    expect(out).toHaveLength(250);
    expect(out[0]).toBe(1);
    expect(out[50]).toBe(51);
  });

  it('xfade with no overlap or a clipped overlap degrades gracefully', () => {
    expect(Array.from(loopSource(ramp(3), 1, 6, 'xfade', 0))).toEqual([1, 2, 3, 1, 2, 3]);
    expect(loopSource(ramp(4), 1, 20, 'xfade', 1000)).toHaveLength(20); // overlap clamped to half the source
  });

  it('empty input or output', () => {
    expect(loopSource(new Float32Array(0), 1, 5, 'seamless')).toEqual(new Float32Array(5));
    expect(loopSource(ramp(3), 1, 0, 'seamless')).toHaveLength(0);
  });

  it('rms of a looped bed equals the rms of the source for seamless loops', () => {
    const src = Float32Array.from({ length: 4800 }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 200 * i) / 48_000));
    expect(rmsDb(loopSource(src, 1, 48_000, 'seamless'))).toBeCloseTo(rmsDb(src), 3);
  });
});
