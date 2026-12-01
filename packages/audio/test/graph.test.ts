import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  AUDIO_GATES,
  MASTER_LUFS,
  MASTER_TRUE_PEAK,
  PRE_LIMITER_MAX,
  PRE_LIMITER_MIN,
  dbToGain,
  defaultGeneratedDir,
  gainLimitGraph,
  initialLimit,
  lengthFilter,
  linearGraph,
  loudnessGate,
  measureGraph,
  mixGraph,
  muxArgs,
  parseEbur128Summary,
  parseProbeDurations,
  planPreLimiter,
  previewGraph,
  resolveCatalogAudio,
  stemInputArgs,
  syncDiffFrames,
  syncGate,
  type LimiterProbe,
} from '../src/index.ts';
import { lastJsonObject } from '../src/proc.ts';
import { tempDirs } from './helpers.ts';

const dirs = tempDirs();
afterAll(() => dirs.cleanup());

const MIX_05 =
  '[0:a]highpass=f=70,acompressor=threshold=0.1:ratio=2.5:attack=10:release=150,pan=stereo|c0=c0|c1=c0[n];' +
  '[2:a]pan=stereo|c0=c0|c1=c0[s];' +
  '[n][1:a][s]amix=inputs=3:normalize=0:duration=longest:dropout_transition=0,alimiter=limit=0.5000:level=0:attack=5:release=50[mix]';

describe('ffmpeg graph strings (golden)', () => {
  it('the mix graph is the SP3 recipe', () => {
    expect(mixGraph(0.5)).toBe(MIX_05);
    expect(mixGraph(0.2371)).toContain('alimiter=limit=0.2371:level=0');
    expect(mixGraph(0.0625)).toContain('limit=0.0625');
  });

  it('stem inputs are raw f32le at 48 kHz with the right channel counts', () => {
    expect(stemInputArgs({ narration: 'n.f32', music: 'm.f32', sfx: 's.f32' })).toEqual([
      '-f', 'f32le', '-ar', '48000', '-ac', '1', '-i', 'n.f32',
      '-f', 'f32le', '-ar', '48000', '-ac', '2', '-i', 'm.f32',
      '-f', 'f32le', '-ar', '48000', '-ac', '1', '-i', 's.f32',
    ]);
  });

  it('pass 1 measures with loudnorm and prints JSON', () => {
    expect(measureGraph(0.5, MASTER_LUFS, MASTER_TRUE_PEAK)).toBe(`${MIX_05};[mix]loudnorm=I=-14:TP=-2.1:LRA=11:print_format=json[o]`);
  });

  it('pass 2 is linear with the measured values and ends in the exact-length filter', () => {
    const measured = { input_i: '-24.31', input_tp: '-8.60', input_lra: '6.20', input_thresh: '-34.80', target_offset: '0.12' };
    expect(linearGraph(0.2371, measured, -14, -2.1, 11, 8_640_000)).toBe(
      `${mixGraph(0.2371)};[mix]loudnorm=I=-14:TP=-2.1:LRA=11:measured_I=-24.31:measured_LRA=6.20:measured_TP=-8.60:measured_thresh=-34.80:offset=0.12:linear=true:print_format=json,` +
        'aresample=48000,apad=whole_len=8640000,atrim=end_sample=8640000[o]',
    );
  });

  it('the length filter resamples from loudnorm 192 kHz, pads and trims to the sample', () => {
    expect(lengthFilter(144_000)).toBe('aresample=48000,apad=whole_len=144000,atrim=end_sample=144000');
  });

  it('the fallback is plain gain plus a limiter at the true-peak target', () => {
    expect(gainLimitGraph(0.5, 9.5, -2.1, 48_000)).toBe(
      `${MIX_05};[mix]volume=9.500dB,alimiter=limit=0.7852:level=0:attack=5:release=50,aresample=48000,apad=whole_len=48000,atrim=end_sample=48000[o]`,
    );
  });

  it('the preview is the same mix without loudnorm, +4 dB', () => {
    expect(previewGraph(48_000)).toBe(`${MIX_05};[mix]volume=4dB,aresample=48000,apad=whole_len=48000,atrim=end_sample=48000[o]`);
    expect(previewGraph(1)).not.toContain('loudnorm');
  });

  it('the mux copies video, encodes AAC 192k and moves moov first', () => {
    expect(muxArgs({ video: 'v.mp4', masterWav: 'm.wav' })).toEqual([
      '-i', 'v.mp4', '-i', 'm.wav', '-map', '0:v', '-map', '1:a', '-c:v', 'copy',
      '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2', '-movflags', '+faststart',
    ]);
  });

  it('soft subtitles add a mov_text track', () => {
    const args = muxArgs({ video: 'v.mp4', masterWav: 'm.wav', srt: 's.srt' });
    expect(args.slice(0, 6)).toEqual(['-i', 'v.mp4', '-i', 'm.wav', '-i', 's.srt']);
    expect(args).toContain('mov_text');
    expect(args.join(' ')).toContain('-map 2:s');
    expect(args.join(' ')).toContain('-metadata:s:s:0 language=eng');
    expect(args.join(' ')).toContain('-c:v copy');
  });
});

describe('adaptive pre-limiter (SP3)', () => {
  const opts = { targetLufs: -14, truePeakTarget: -2.1, trimDb: 0 };
  const probe = (limit: number, inputI: number, inputTp: number): LimiterProbe => ({ limit, inputI, inputTp });

  it('is done at once when linear loudnorm is already reachable at the default ceiling', () => {
    const plan = planPreLimiter([probe(PRE_LIMITER_MAX, -16, -9)], opts);
    expect(plan).toEqual({ requiredGainDb: 2, predictedTpDb: -7, done: true });
  });

  it('first step is the SP3 formula: ceiling = TP - required gain - 0.4 dB', () => {
    // SP3's numbers: a peak-to-loudness ratio of 15.7 dB at I = -24 -> needs +10 dB -> true peak would reach +1.7
    const plan = planPreLimiter([probe(0.5, -24, -8.3)], opts);
    expect(plan.done).toBe(false);
    expect(plan.requiredGainDb).toBeCloseTo(10, 10);
    expect(plan.predictedTpDb).toBeCloseTo(1.7, 10);
    expect(plan.next).toBeCloseTo(dbToGain(-2.1 - 10 - 0.4), 10);
    expect(plan.next).toBeCloseTo(0.2371, 4);
  });

  it('accepts a prediction up to 0.1 dB under the target without another step', () => {
    expect(planPreLimiter([probe(0.5, -20, -8.1)], opts).done).toBe(false); // predicted -2.1: over the -2.2 acceptance line
    expect(planPreLimiter([probe(0.5, -20, -8.25)], opts).done).toBe(true); // predicted -2.25
  });

  it('later steps follow the secant, because lowering the ceiling also lowers the loudness', () => {
    // measured on real material: ceiling -6.02 dB gave I -23.05 / TP -6.29 (predicted +2.76); the SP3 step to -11.55 dB gave
    // I -24.8 / TP -11.55 (predicted -0.75). Slope 0.635 per dB, so the next ceiling is 1.75 dB over the aim / 0.635 further down.
    const history = [probe(0.5, -23.05, -6.29), probe(dbToGain(-11.55), -24.8, -11.55)];
    const plan = planPreLimiter(history, opts);
    expect(plan.done).toBe(false);
    expect(plan.predictedTpDb).toBeCloseTo(-0.75, 6);
    const slope = (-0.75 - 2.76) / (-11.55 - -6.0206);
    expect(20 * Math.log10(plan.next as number)).toBeCloseTo(-11.55 - (-0.75 - -2.5) / slope, 2);
    expect(plan.next).toBeLessThan(dbToGain(-11.55));
  });

  it('falls back to a fixed slope when two probes tell nothing, and always steps down by at least 0.25 dB', () => {
    const flat = planPreLimiter([probe(0.5, -20, -5), probe(0.4, -20, -5)], opts); // the ceiling changed nothing: no slope to follow
    expect(flat.done).toBe(false);
    expect(20 * Math.log10(flat.next as number)).toBeCloseTo(20 * Math.log10(0.4) - (1 + 2.5) / 0.6, 2);
    const steep = planPreLimiter([probe(0.5, -19.32, -6.02), probe(dbToGain(-7.02), -18.87, -7.02)], opts); // slope 1.45: a computed step of 0.24 dB
    expect(20 * Math.log10(steep.next as number)).toBeCloseTo(-7.02 - 0.25, 2);
  });

  it('clamps the ceiling to [0.0625, 0.5] and stops when nothing lower is allowed', () => {
    expect(planPreLimiter([probe(0.5, -50, -30)], opts).next).toBe(PRE_LIMITER_MIN);
    const exhausted = planPreLimiter([probe(0.5, -50, -30), probe(PRE_LIMITER_MIN, -58, -24.08)], opts);
    expect(exhausted.done).toBe(true);
    expect(exhausted.next).toBeUndefined();
    expect(exhausted.predictedTpDb).toBeGreaterThan(0);
    expect(initialLimit(0)).toBe(0.5);
  });

  it('a louder-than-target mix that peaks high needs no extra limiting', () => {
    expect(planPreLimiter([probe(0.5, -8, -1)], opts)).toMatchObject({ done: true, requiredGainDb: -6 });
  });

  it('the retry trim aims every ceiling lower by that many dB', () => {
    expect(initialLimit(-1)).toBeCloseTo(0.5 * dbToGain(-1), 10);
    expect(initialLimit(6)).toBe(PRE_LIMITER_MAX); // a positive trim cannot raise the ceiling past the maximum
    const plan = planPreLimiter([probe(initialLimit(-1), -24, -9.3)], { ...opts, trimDb: -1 });
    expect(plan.next).toBeCloseTo(dbToGain(-2.1 - 0.4 - 1 - 10), 10);
  });

  it('refuses an empty history', () => {
    expect(() => planPreLimiter([], opts)).toThrow(/probe/);
  });
});

describe('ebur128 and ffprobe parsing', () => {
  const SUMMARY = `[Parsed_ebur128_0 @ 0xae4c4c900] t: 4.9 M: -21.9 S: -21.9 I: -21.8 LUFS LRA: 0.0 LU FTPK: -18.1 -18.1 dBFS TPK: -18.1 -18.1 dBFS
[Parsed_ebur128_0 @ 0xae4c4c900] Summary:

  Integrated loudness:
    I:         -21.8 LUFS
    Threshold: -31.8 LUFS

  Loudness range:
    LRA:         6.5 LU
    Threshold: -41.8 LUFS
    LRA low:   -25.0 LUFS
    LRA high:  -18.5 LUFS

  True peak:
    Peak:      -18.1 dBFS
[out#0/null @ 0xae4c4c180] video:0KiB audio:469KiB`;

  it('reads integrated loudness, range, true peak and threshold from the Summary block, not from frame logs', () => {
    expect(parseEbur128Summary(SUMMARY)).toEqual({ integrated: -21.8, threshold: -31.8, lra: 6.5, truePeak: -18.1 });
  });

  it('reads silence as -Infinity and fails loudly on unparsable text', () => {
    const silent = SUMMARY.replace('-21.8 LUFS\n    Threshold', '-inf LUFS\n    Threshold').replace('-18.1 dBFS\n[out', '-inf dBFS\n[out');
    expect(parseEbur128Summary(silent).integrated).toBe(-Infinity);
    expect(parseEbur128Summary(silent).truePeak).toBe(-Infinity);
    expect(() => parseEbur128Summary('nothing here')).toThrow(/ebur128/);
  });

  it('extracts the last JSON object from ffmpeg stderr', () => {
    const stderr = 'frame noise {not json}\n[Parsed_loudnorm_0 @ 0x1] \n{\n\t"input_i" : "-24.31",\n\t"normalization_type" : "linear"\n}\nmore';
    expect(lastJsonObject(stderr)).toEqual({ input_i: '-24.31', normalization_type: 'linear' });
    expect(() => lastJsonObject('no braces')).toThrow(/JSON/);
  });

  it('reads stream durations from ffprobe JSON, falling back to the container', () => {
    const json = JSON.stringify({ streams: [{ codec_type: 'video', duration: '180.000000' }, { codec_type: 'audio', duration: '179.990000' }], format: { duration: '180.0' } });
    expect(parseProbeDurations(json)).toEqual({ video: 180, audio: 179.99 });
    const noStream = JSON.stringify({ streams: [{ codec_type: 'audio', duration: 'N/A' }], format: { duration: '12.5' } });
    expect(parseProbeDurations(noStream)).toEqual({ audio: 12.5 });
    expect(parseProbeDurations(JSON.stringify({ streams: [] }))).toEqual({});
  });
});

describe('final-file gates', () => {
  const loud = (integrated: number, truePeak: number) => ({ integrated, truePeak, lra: 5, threshold: -24 });

  it('passes within 0.5 LU and a true peak at or below -1.0 dBTP', () => {
    expect(loudnessGate(loud(-14.0, -1.7))).toEqual([]);
    expect(loudnessGate(loud(-14.5, -1.0))).toEqual([]);
    expect(loudnessGate(loud(-13.5, -3))).toEqual([]);
  });

  it('warns between 0.5 and 1.0 LU, fails beyond 1.0 LU', () => {
    expect(loudnessGate(loud(-14.7, -2)).map((d) => [d.level, d.code])).toEqual([['warn', 'LOUDNESS_DRIFT']]);
    expect(loudnessGate(loud(-13.2, -2)).map((d) => [d.level, d.code])).toEqual([['warn', 'LOUDNESS_DRIFT']]);
    expect(loudnessGate(loud(-14.0 - 1.0, -2)).map((d) => d.level)).toEqual(['warn']); // exactly 1.0 LU is still a warning, not a failure
    expect(loudnessGate(loud(-15.2, -2)).map((d) => [d.level, d.code])).toEqual([['error', 'LOUDNESS_OFF']]);
    expect(loudnessGate(loud(-12.5, -2)).map((d) => [d.level, d.code])).toEqual([['error', 'LOUDNESS_OFF']]);
  });

  it('fails a true peak above -1.0 dBTP, and silence', () => {
    expect(loudnessGate(loud(-14, -0.9)).map((d) => d.code)).toEqual(['TRUE_PEAK_HIGH']);
    expect(loudnessGate(loud(-14, -1.0))).toEqual([]);
    expect(loudnessGate(loud(-Infinity, -Infinity)).map((d) => d.code)).toEqual(['LOUDNESS_OFF']);
    expect(AUDIO_GATES.truePeakFailDb).toBe(-1.0);
  });

  it('A/V sync: at most one frame apart', () => {
    expect(syncDiffFrames(180, 180)).toBe(0);
    expect(syncGate(180, 180)).toEqual([]);
    expect(syncGate(180, 180 - 1 / 30)).toEqual([]); // exactly one frame
    expect(syncGate(180, 180 - 1 / 30 + 0.001)).toEqual([]);
    expect(syncGate(180, 179.9).map((d) => d.code)).toEqual(['AV_SYNC']);
    expect(syncGate(180, undefined).map((d) => d.code)).toEqual(['NO_AUDIO']);
    expect(syncGate(undefined, 180).map((d) => d.code)).toEqual(['NO_VIDEO']);
    expect(syncDiffFrames(undefined, 1)).toBe(Infinity);
  });
});

describe('catalog audio lookup', () => {
  it('resolves a manifest file under the generated directory, and an absolute path as is', () => {
    const generated = dirs.make();
    mkdirSync(path.join(generated, 'audio'));
    writeFileSync(path.join(generated, 'audio', 'x.wav'), 'x');
    expect(resolveCatalogAudio(generated, 'audio/x.wav')).toBe(path.join(generated, 'audio', 'x.wav'));
    expect(resolveCatalogAudio('/nonexistent', path.join(generated, 'audio', 'x.wav'))).toBe(path.join(generated, 'audio', 'x.wav'));
  });

  it('tells the user to run pnpm catalog:build when the file has not been generated', () => {
    expect(() => resolveCatalogAudio(dirs.make(), 'audio/music.calm_1.wav')).toThrow(/pnpm catalog:build/);
    expect(() => resolveCatalogAudio(dirs.make(), 'audio/music.calm_1.wav')).toThrow(/music\.calm_1\.wav/);
  });

  it('refuses a relative file that escapes the generated directory', () => {
    expect(() => resolveCatalogAudio(dirs.make(), '../../etc/passwd')).toThrow(/outside/);
  });

  it('the default generated directory is the catalog package generated/ folder', () => {
    expect(defaultGeneratedDir().endsWith(path.join('packages', 'catalog', 'generated'))).toBe(true);
  });
});
