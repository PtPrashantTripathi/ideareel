import { statSync } from 'node:fs';
import path from 'node:path';
import fc from 'fast-check';
import { afterAll, describe, expect, it } from 'vitest';
import { SPF, SR, type AudioPlan } from '@ideareel/contracts';
import { buildStems, dbToGain, peakDb, readF32, renderStems, rmsDb, writeF32, type DecodeFn } from '../src/index.ts';
import { tempDirs } from './helpers.ts';

const dirs = tempDirs();
afterAll(() => dirs.cleanup());

const FRAMES = 90; // a 3 s programme
const TOTAL = FRAMES * SPF;
const db = (gain: number): number => 20 * Math.log10(gain);

type Narration = AudioPlan['narration'][number];
type Music = AudioPlan['music'][number];
type Sfx = AudioPlan['sfx'][number];

function plan(parts: { narration?: Narration[]; music?: Music[]; sfx?: Sfx[]; duck?: AudioPlan['duck'] }): AudioPlan {
  return { totalSamples: TOTAL, narration: parts.narration ?? [], music: parts.music ?? [], duck: parts.duck ?? [], sfx: parts.sfx ?? [], master: { lufs: -14, tp: -1.5 } };
}

function clip(dir: string, name: string, samples: Float32Array, offset: number, gainDb = 0): Narration {
  const file = path.join(dir, `${name}.f32`);
  writeF32(file, samples);
  return { line: name, cast: 'narrator', file, offset, length: samples.length, gainDb };
}

const bedSegment = (overrides: Partial<Music> = {}): Music => ({
  asset: 'music.test',
  file: 'bed.wav',
  from: 0,
  to: FRAMES,
  gainDb: 0,
  loop: 'seamless',
  xfadeFrames: 0,
  fadeInFrames: 0,
  fadeOutFrames: 0,
  duck: false,
  ...overrides,
});

/** A constant stereo bed at 0.1 amplitude (-20 dBFS), `seconds` long. */
const constantBed = (seconds: number, value = 0.1): Float32Array => new Float32Array(seconds * SR * 2).fill(value);

function decoder(files: Record<string, Float32Array>): DecodeFn {
  return (file, channels) => {
    const data = files[file];
    if (!data) return Promise.reject(new Error(`unexpected file ${file}`));
    if (channels === 1 && file.startsWith('bed')) return Promise.reject(new Error('music must be decoded as stereo'));
    return Promise.resolve(data);
  };
}

const options = (p: AudioPlan, files: Record<string, Float32Array> = {}) => ({ audio: p, totalFrames: FRAMES, generatedDir: '/unused', decode: decoder(files) });

describe('stem length invariants', () => {
  it('every stem is exactly totalFrames * 1600 samples (music is stereo)', async () => {
    const dir = dirs.make();
    const p = plan({
      narration: [clip(dir, 'a', new Float32Array(30_000).fill(0.2), 20 * SPF), clip(dir, 'b', new Float32Array(20_000).fill(0.2), 50 * SPF)],
      music: [bedSegment()],
      sfx: [{ asset: 'sfx.pop', file: 'pop.wav', offset: 10 * SPF, gainDb: 0, src: 's1.1' }],
    });
    const stems = await renderStems(options(p, { 'bed.wav': constantBed(1), 'pop.wav': new Float32Array(7000).fill(0.5) }));
    expect(stems.totalSamples).toBe(TOTAL);
    expect(stems.narration).toHaveLength(TOTAL);
    expect(stems.sfx).toHaveLength(TOTAL);
    expect(stems.music).toHaveLength(2 * TOTAL);
    expect(stems.diags).toEqual([]);
  });

  it('writes raw f32le files of the right byte sizes', async () => {
    const dir = dirs.make();
    const p = plan({ narration: [clip(dir, 'a', new Float32Array(1000).fill(0.2), 0)], music: [bedSegment()] });
    const out = path.join(dir, 'stems');
    const built = await buildStems({ ...options(p, { 'bed.wav': constantBed(1) }), outDir: out });
    expect(built.files).toEqual({ narration: path.join(out, 'narration.f32'), music: path.join(out, 'music.f32'), sfx: path.join(out, 'sfx.f32') });
    expect(statSync(built.files.narration).size).toBe(TOTAL * 4);
    expect(statSync(built.files.music).size).toBe(TOTAL * 8);
    expect(statSync(built.files.sfx).size).toBe(TOTAL * 4);
    expect(readF32(built.files.narration)).toHaveLength(TOTAL);
  });

  it('an empty plan gives silent stems of full length', async () => {
    const stems = await renderStems(options(plan({})));
    expect(stems.narration).toEqual(new Float32Array(TOTAL));
    expect(stems.music).toEqual(new Float32Array(2 * TOTAL));
    expect(stems.sfx).toEqual(new Float32Array(TOTAL));
  });

  it('rejects a plan whose totalSamples disagrees with totalFrames', async () => {
    await expect(renderStems({ ...options(plan({})), audio: { ...plan({}), totalSamples: TOTAL + 1 } })).rejects.toThrow(/totalSamples/);
    await expect(renderStems({ ...options(plan({})), totalFrames: 0 })).rejects.toThrow(/positive integer/);
  });

  it('property: any mix of clips, cues and segments keeps every stem at exactly the programme length', async () => {
    const dir = dirs.make();
    const narrationFile = path.join(dir, 'prop.f32');
    writeF32(narrationFile, new Float32Array(20_000).fill(0.3));
    const clipArb = fc.record({ offset: fc.integer({ min: 0, max: FRAMES + 5 }), length: fc.integer({ min: 1, max: 20_000 }), gainDb: fc.integer({ min: -12, max: 6 }) });
    const sfxArb = fc.record({ offset: fc.integer({ min: 0, max: TOTAL + 5000 }), gainDb: fc.integer({ min: -6, max: 6 }) });
    const segArb = fc.record({ from: fc.integer({ min: 0, max: FRAMES - 1 }), to: fc.integer({ min: 1, max: FRAMES + 20 }), loop: fc.constantFrom('none', 'seamless', 'xfade' as const), fade: fc.integer({ min: 0, max: 40 }) });
    await fc.assert(
      fc.asyncProperty(fc.array(clipArb, { maxLength: 5 }), fc.array(sfxArb, { maxLength: 4 }), fc.array(segArb, { maxLength: 2 }), async (clips, cues, segs) => {
        const p = plan({
          narration: clips.map((c, i) => ({ line: `l${i}`, cast: 'n', file: narrationFile, offset: c.offset * SPF, length: c.length, gainDb: c.gainDb })),
          sfx: cues.map((c, i) => ({ asset: 'sfx.pop', file: 'pop.wav', offset: c.offset, gainDb: c.gainDb, src: `s${i}` })),
          music: segs.map((s) => bedSegment({ from: s.from, to: s.to, loop: s.loop, xfadeFrames: 6, fadeInFrames: s.fade, fadeOutFrames: s.fade })),
          duck: [[0, 0], [30, -8], [60, 0]],
        });
        const stems = await renderStems(options({ ...p, music: p.music.map((m) => ({ ...m, duck: true })) }, { 'bed.wav': constantBed(1), 'pop.wav': new Float32Array(3000).fill(0.4) }));
        expect(stems.narration).toHaveLength(TOTAL);
        expect(stems.music).toHaveLength(2 * TOTAL);
        expect(stems.sfx).toHaveLength(TOTAL);
        for (const stem of [stems.narration, stems.music, stems.sfx]) for (const v of stem) if (!Number.isFinite(v)) throw new Error('non-finite sample');
      }),
      { numRuns: 25 },
    );
  });
});

describe('narration clips', () => {
  it('sit at their exact sample offsets with the plan gain and 6 ms / 25 ms fades', async () => {
    const dir = dirs.make();
    const offset = 20 * SPF;
    const length = SR; // 1 s
    const p = plan({ narration: [clip(dir, 'a', new Float32Array(length).fill(0.5), offset, -6.0206)] });
    const { narration } = await renderStems(options(p));
    const g = dbToGain(-6.0206) * 0.5; // 0.25
    expect(narration.subarray(0, offset).every((v) => v === 0)).toBe(true); // silence before the clip
    expect(narration[offset]).toBe(0); // fade-in starts at exactly 0
    expect(narration[offset + 144]).toBeCloseTo(g * 0.5, 4); // half way through the 288-sample fade-in
    expect(narration[offset + 288]).toBeCloseTo(g, 5); // full level once the fade-in is over
    expect(narration[offset + length - 1200 - 1]).toBeCloseTo(g, 5); // still full just before the 1200-sample fade-out
    expect(narration[offset + length - 600]).toBeCloseTo(g * 0.5, 3);
    expect(narration[offset + length - 1]).toBe(0); // fade-out ends at exactly 0
    expect(narration.subarray(offset + length).every((v) => v === 0)).toBe(true); // silence after
  });

  it('applies each clip its own gainDb', async () => {
    const dir = dirs.make();
    const p = plan({
      narration: [clip(dir, 'a', new Float32Array(SR).fill(0.1), 0, 0), clip(dir, 'b', new Float32Array(SR).fill(0.1), 40 * SPF, 12)],
    });
    const { narration } = await renderStems(options(p));
    expect(narration[SR / 2]).toBeCloseTo(0.1, 6);
    expect(narration[40 * SPF + SR / 2]).toBeCloseTo(0.1 * dbToGain(12), 5);
  });

  it('adds clips that overlap and warns about it', async () => {
    const dir = dirs.make();
    const p = plan({ narration: [clip(dir, 'a', new Float32Array(SR).fill(0.1), 0), clip(dir, 'b', new Float32Array(SR).fill(0.1), 20_000)] });
    const { narration, diags } = await renderStems(options(p));
    expect(narration[30_000]).toBeCloseTo(0.2, 6);
    expect(diags.map((d) => d.code)).toEqual(['NARRATION_OVERLAP']);
  });

  it('cuts a clip that runs past the end, and skips one that starts beyond it, with warnings', async () => {
    const dir = dirs.make();
    const p = plan({
      narration: [clip(dir, 'late', new Float32Array(SR).fill(0.1), TOTAL - 2000), clip(dir, 'gone', new Float32Array(100).fill(0.1), TOTAL + 10)],
    });
    const { narration, diags } = await renderStems(options(p));
    expect(narration).toHaveLength(TOTAL);
    expect(narration[TOTAL - 1]).toBe(0); // the cut end still fades out
    expect(narration[TOTAL - 1000]).toBeGreaterThan(0);
    expect(diags.map((d) => d.code).sort()).toEqual(['NARRATION_CLIPPED', 'NARRATION_OUTSIDE']);
  });

  it('warns when the file holds fewer samples than the plan says, and uses what exists', async () => {
    const dir = dirs.make();
    const short = clip(dir, 'short', new Float32Array(2000).fill(0.1), 0);
    const { narration, diags } = await renderStems(options(plan({ narration: [{ ...short, length: 5000 }] })));
    expect(diags.map((d) => d.code)).toEqual(['NARRATION_SHORT']);
    expect(narration[500]).toBeCloseTo(0.1, 6);
    expect(narration[2500]).toBe(0);
  });
});

describe('sfx cues', () => {
  it('align on the first audible sample: the cue offset is where the file starts, and peaks land at -12 dBFS', async () => {
    // a file whose onset is 100 samples in (like a catalog sfx with onsetMs): a short sine burst after 100 samples of silence
    const file = new Float32Array(2000);
    for (let i = 0; i < 400; i++) file[100 + i] = Math.sin((2 * Math.PI * 1000 * i) / SR) * 0.7;
    const offset = 30 * SPF;
    const { sfx } = await renderStems(options(plan({ sfx: [{ asset: 'sfx.pop', file: 'pop.wav', offset, gainDb: 0, src: 's1.1' }] }), { 'pop.wav': file }));
    expect(sfx.subarray(0, offset + 100).every((v) => v === 0)).toBe(true);
    const firstAudible = sfx.findIndex((v) => Math.abs(v) > 1e-6);
    expect(firstAudible).toBe(offset + 101); // file sample 101 is the first non-zero (sin(0) = 0 at 100)
    expect(peakDb(sfx)).toBeCloseTo(-12, 1);
  });

  it('adds the cue gainDb on top of the -12 dBFS normalisation', async () => {
    const file = new Float32Array(500).fill(0.5);
    const { sfx } = await renderStems(options(plan({ sfx: [{ asset: 'sfx.ding', file: 'ding.wav', offset: 0, gainDb: -6, src: 's1.1' }] }), { 'ding.wav': file }));
    expect(peakDb(sfx)).toBeCloseTo(-18, 1);
  });

  it('truncates a cue that runs past the end and ignores one that starts beyond it', async () => {
    const file = new Float32Array(10_000).fill(0.5);
    const p = plan({
      sfx: [
        { asset: 'sfx.pop', file: 'pop.wav', offset: TOTAL - 4000, gainDb: 0, src: 'a' },
        { asset: 'sfx.pop', file: 'pop.wav', offset: TOTAL + 1, gainDb: 0, src: 'b' },
      ],
    });
    const { sfx, diags } = await renderStems(options(p, { 'pop.wav': file }));
    expect(sfx).toHaveLength(TOTAL);
    expect(sfx[TOTAL - 1]).toBeGreaterThan(0);
    expect(diags.map((d) => d.code)).toEqual(['SFX_OUTSIDE']);
  });

  it('two cues at nearby offsets add up', async () => {
    const file = new Float32Array(100).fill(0.5);
    const p = plan({
      sfx: [
        { asset: 'sfx.pop', file: 'pop.wav', offset: 1000, gainDb: 0, src: 'a' },
        { asset: 'sfx.pop', file: 'pop.wav', offset: 1050, gainDb: 0, src: 'b' },
      ],
    });
    const { sfx } = await renderStems(options(p, { 'pop.wav': file }));
    expect(sfx[1025]).toBeCloseTo(dbToGain(-12), 5);
    expect(sfx[1075]).toBeCloseTo(2 * dbToGain(-12), 5);
  });
});

describe('music bed', () => {
  it('is normalised to about -28 dBFS RMS whatever the source level', async () => {
    for (const level of [0.3, 0.1, 0.02]) {
      const { music } = await renderStems(options(plan({ music: [bedSegment()] }), { 'bed.wav': constantBed(1, level) }));
      expect(rmsDb(music)).toBeCloseTo(-28, 1);
    }
  });

  it('never applies more than 18 dB of normalisation either way', async () => {
    const hot = await renderStems(options(plan({ music: [bedSegment()] }), { 'bed.wav': constantBed(1, 0.5) })); // -6 dBFS: wants -22 dB
    expect(rmsDb(hot.music)).toBeCloseTo(-6.0206 - 18, 1);
    const faint = await renderStems(options(plan({ music: [bedSegment()] }), { 'bed.wav': constantBed(1, 0.004) })); // -48 dBFS: wants +20 dB
    expect(rmsDb(faint.music)).toBeCloseTo(-47.96 + 18, 1);
    const gated = await renderStems(options(plan({ music: [bedSegment()] }), { 'bed.wav': constantBed(1, 0.0005) })); // below the -50 dB gate: unmeasurable, left alone
    expect(rmsDb(gated.music)).toBeCloseTo(-66.02, 1);
  });

  it('adds the plan gainDb on top of the normalisation', async () => {
    const { music } = await renderStems(options(plan({ music: [bedSegment({ gainDb: -3 })] }), { 'bed.wav': constantBed(1) }));
    expect(rmsDb(music)).toBeCloseTo(-31, 1);
  });

  it('fades in from 0 and out to 0 over the planned frames', async () => {
    const p = plan({ music: [bedSegment({ fadeInFrames: 15, fadeOutFrames: 30 })] });
    const { music } = await renderStems(options(p, { 'bed.wav': constantBed(1) }));
    const full = dbToGain(-28 - -20) * 0.1; // normalised constant 0.1 -> -28 dBFS
    expect(music[0]).toBe(0);
    expect(music[1]).toBe(0); // both channels
    expect(music[2 * 7 * SPF]).toBeCloseTo(full * (7 / 15), 4); // 7 frames into the 15-frame fade-in
    expect(music[2 * 15 * SPF]).toBeCloseTo(full, 5);
    expect(music[2 * (TOTAL - 1)]).toBe(0);
    expect(music[2 * (TOTAL - 1) + 1]).toBe(0);
    expect(music[2 * (TOTAL - 15 * SPF)]).toBeCloseTo(full * 0.5, 3); // half way through the 30-frame fade-out
  });

  it('is ducked -8 dB under speech and 0 dB far from it, interpolating in dB on the ramps', async () => {
    const duck: AudioPlan['duck'] = [[0, 0], [20, 0], [25, -8], [60, -8], [72, 0], [90, 0]];
    const p = plan({ music: [bedSegment({ duck: true })], duck });
    const { music } = await renderStems(options(p, { 'bed.wav': constantBed(1) }));
    const at = (frame: number): number => music[2 * frame * SPF] as number;
    expect(db(at(40) / at(5))).toBeCloseTo(-8, 2);
    expect(db(at(10) / at(80))).toBeCloseTo(0, 6); // both far from speech: identical level
    expect(db(at(22.5) / at(5))).toBeCloseTo(-4, 1); // mid-ramp
    expect(db(at(66) / at(5))).toBeCloseTo(-4, 1);
  });

  it('is not ducked when the segment says duck: false, even if the plan has a duck envelope', async () => {
    const duck: AudioPlan['duck'] = [[0, 0], [20, 0], [25, -8], [60, -8], [72, 0]];
    const { music } = await renderStems(options(plan({ music: [bedSegment({ duck: false })], duck }), { 'bed.wav': constantBed(1) }));
    expect(music[2 * 40 * SPF]).toBe(music[2 * 5 * SPF]);
  });

  it('places a segment between its from and to frames only', async () => {
    const p = plan({ music: [bedSegment({ from: 30, to: 60 })] });
    const { music } = await renderStems(options(p, { 'bed.wav': constantBed(1) }));
    expect(music.subarray(0, 2 * 30 * SPF).every((v) => v === 0)).toBe(true);
    expect(music[2 * 30 * SPF]).not.toBe(0);
    expect(music[2 * (60 * SPF - 1)]).not.toBe(0);
    expect(music.subarray(2 * 60 * SPF).every((v) => v === 0)).toBe(true);
  });

  it('clips a segment that runs past the programme end and ignores an empty one', async () => {
    const p = plan({ music: [bedSegment({ from: 60, to: 500 }), bedSegment({ from: 40, to: 40 })] });
    const { music, diags } = await renderStems(options(p, { 'bed.wav': constantBed(1) }));
    expect(music).toHaveLength(2 * TOTAL);
    expect(music[2 * (TOTAL - 1)]).not.toBe(0);
    expect(diags.map((d) => d.code)).toEqual(['MUSIC_EMPTY']);
  });

  it('loops a short bed seamlessly: the seam repeats the start with no gap or glitch', async () => {
    const n = SR; // a 1 s bed that completes whole cycles (100 Hz)
    const bed = new Float32Array(2 * n);
    for (let i = 0; i < n; i++) bed[2 * i] = bed[2 * i + 1] = 0.3 * Math.sin((2 * Math.PI * 100 * i) / SR);
    const { music } = await renderStems(options(plan({ music: [bedSegment({ loop: 'seamless' })] }), { 'bed.wav': bed }));
    for (const k of [0, 1, 17, 480, 5000]) {
      expect(music[2 * (n + k)]).toBeCloseTo(music[2 * k] as number, 6);
      expect(music[2 * (2 * n + k)]).toBeCloseTo(music[2 * k] as number, 6);
    }
    const step = Math.abs((music[2] as number) - (music[0] as number)) * 1.05 + 1e-6;
    expect(Math.abs((music[2 * n] as number) - (music[2 * (n - 1)] as number))).toBeLessThanOrEqual(step);
  });

  it('cross-fades looped copies for xfade beds: level stays steady through the seam', async () => {
    let state = 99;
    const rand = (): number => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296) * 2 - 1;
    const bed = Float32Array.from({ length: 2 * SR }, () => rand() * 0.2); // 1 s of stereo noise
    const x = 6; // 6-frame (9600-sample) cross-fade
    const { music } = await renderStems(options(plan({ music: [bedSegment({ loop: 'xfade', xfadeFrames: x })] }), { 'bed.wav': bed }));
    const hop = SR - x * SPF;
    const rms = (from: number, to: number): number => rmsDb(music.subarray(2 * from, 2 * to));
    expect(Math.abs(rms(hop, hop + x * SPF) - rms(hop - 30_000, hop - 20_000))).toBeLessThan(1.2);
  });
});

describe('everything together', () => {
  it('builds the three stems of a small programme with the music ducked under the narration', async () => {
    const dir = dirs.make();
    const speech = new Float32Array(2 * SR).fill(0.1);
    const p = plan({
      narration: [clip(dir, 'a', speech, 20 * SPF)],
      music: [bedSegment({ duck: true, fadeInFrames: 5, fadeOutFrames: 10 })],
      duck: [[0, 0], [15, 0], [20, -8], [60, -8], [72, 0], [90, 0]],
      sfx: [{ asset: 'sfx.pop', file: 'pop.wav', offset: 25 * SPF, gainDb: 0, src: 's1.1' }],
    });
    const built = await buildStems({ ...options(p, { 'bed.wav': constantBed(1), 'pop.wav': new Float32Array(500).fill(0.5) }), outDir: path.join(dir, 'stems') });
    const [narration, music, sfx] = [readF32(built.files.narration), readF32(built.files.music), readF32(built.files.sfx)];
    expect([narration.length, music.length, sfx.length]).toEqual([TOTAL, 2 * TOTAL, TOTAL]);
    expect(narration[20 * SPF + 5000]).toBeCloseTo(0.1, 6);
    expect(sfx[25 * SPF + 10]).toBeCloseTo(dbToGain(-12), 4);
    expect(db((music[2 * 40 * SPF] as number) / (music[2 * 10 * SPF] as number))).toBeCloseTo(-8, 2);
  });
});
