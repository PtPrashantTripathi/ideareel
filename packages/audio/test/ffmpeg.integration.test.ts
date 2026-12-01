import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { catalogView, loadCatalog } from '@ideareel/catalog';
import { FPS, SPF, SR, type AudioPlan } from '@ideareel/contracts';
import {
  buildStems,
  FakeTts,
  decodeToF32,
  defaultGeneratedDir,
  masterAudio,
  measureLoudness,
  muxFinal,
  peakDb,
  previewMix,
  probeDurations,
  qaAudio,
  readF32,
  renderStems,
  rmsDb,
  synthesizeLine,
  type MasterResult,
  type StemFiles,
} from '../src/index.ts';
import { ffmpeg, ffprobe } from '../src/proc.ts';
import { FFMPEG_AVAILABLE, duckPointsFor, narratorVoice, speechProgramme, synthPad, tempDirs, wavBytes, type Programme } from './helpers.ts';

// Integration tier: real ffmpeg on synthetic audio (no network, no assets needed). Skipped, loudly, when ffmpeg is not installed.
// The programme is 24 s of speech-like narration (the SP3 generator: level and pitch vary, so LRA > 0 and the peak-to-loudness
// ratio is realistic), a stereo pad with the duck envelope, and SFX pops.

const dirs = tempDirs();
afterAll(() => dirs.cleanup());

const SECONDS = 24;

async function syntheticVideo(file: string, frames: number): Promise<void> {
  await ffmpeg(['-f', 'lavfi', '-i', `color=c=0x203040:s=320x180:r=${FPS}`, '-frames:v', String(frames), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file]);
}

async function streams(file: string): Promise<{ codec_type: string; codec_name: string; sample_rate?: string; channels?: number }[]> {
  const { stdout } = await ffprobe(['-show_entries', 'stream=codec_type,codec_name,sample_rate,channels', '-of', 'json', file]);
  return (JSON.parse(stdout.toString('utf8')) as { streams: { codec_type: string; codec_name: string; sample_rate?: string; channels?: number }[] }).streams;
}

/** Top-level MP4 boxes in order, so a test can prove moov comes before mdat (+faststart). */
function topLevelBoxes(file: string): string[] {
  const bytes = readFileSync(file);
  const boxes: string[] = [];
  for (let at = 0; at + 8 <= bytes.length; ) {
    const size = bytes.readUInt32BE(at);
    boxes.push(bytes.toString('latin1', at + 4, at + 8));
    if (size < 8) break;
    at += size;
  }
  return boxes;
}

describe.skipIf(!FFMPEG_AVAILABLE)('stems -> master -> mux -> QA (ffmpeg)', () => {
  const dir = dirs.make();
  let programme: Programme;
  let audio: AudioPlan;
  let stems: StemFiles;
  let master: MasterResult;
  const masterWav = path.join(dir, 'master.wav');
  const video = path.join(dir, 'video.mp4');

  beforeAll(async () => {
    programme = speechProgramme(dir, SECONDS);
    const bed = path.join(dir, 'bed.wav');
    writeFileSync(bed, wavBytes(synthPad(SR * 10), 2)); // a 10 s bed: loops (cross-faded) to fill 24 s
    const pop = path.join(dir, 'pop.wav');
    writeFileSync(pop, wavBytes(Float32Array.from({ length: 9600 }, (_, i) => Math.sin((2 * Math.PI * 880 * i) / SR) * Math.exp(-i / 2000) * 0.6), 1));
    audio = {
      totalSamples: programme.totalSamples,
      narration: programme.narration,
      music: [{ asset: 'music.test', file: bed, from: 0, to: programme.totalFrames, gainDb: 0, loop: 'xfade', xfadeFrames: 48, fadeInFrames: 15, fadeOutFrames: 45, duck: true }],
      duck: programme.duck,
      sfx: [60, 250, 480].map((frame, i) => ({ asset: 'sfx.pop', file: pop, offset: frame * SPF, gainDb: 0, src: `s${i}` })),
      master: { lufs: -14, tp: -1.5 },
    };
    const built = await buildStems({ audio, totalFrames: programme.totalFrames, outDir: path.join(dir, 'stems'), generatedDir: dir });
    stems = built.files;
    master = await masterAudio({ stems, totalSamples: programme.totalSamples, out: masterWav });
    await syntheticVideo(video, programme.totalFrames);
  }, 180_000);

  it('builds stems of exactly the programme length from real decoded files', () => {
    expect(readF32(stems.narration)).toHaveLength(programme.totalSamples);
    expect(readF32(stems.music)).toHaveLength(2 * programme.totalSamples);
    expect(readF32(stems.sfx)).toHaveLength(programme.totalSamples);
  });

  it('normalises the real decoded bed to about -28 dBFS RMS and ducks it under the narration', async () => {
    const plain = await renderStems({ audio: { ...audio, music: audio.music.map((m) => ({ ...m, duck: false })) }, totalFrames: programme.totalFrames, generatedDir: dir });
    const bed = plain.music.subarray(2 * 60 * SPF, 2 * 660 * SPF); // clear of the fades
    expect(Math.abs(rmsDb(bed) + 28)).toBeLessThan(1);
    const ducked = readF32(stems.music).subarray(2 * 60 * SPF, 2 * 660 * SPF);
    expect(rmsDb(ducked)).toBeLessThan(rmsDb(bed) - 4); // narration covers most of the programme: the bed sits well below its unducked level
  });

  it('masters to -14 LUFS +/- 0.5 LU with loudnorm in LINEAR mode (the adaptive pre-limiter works on speech-like signals)', () => {
    expect(master.normalizationType).toBe('linear');
    expect(master.method).toBe('linear');
    expect(master.diags).toEqual([]);
    expect(Math.abs(master.loudness.integrated + 14)).toBeLessThanOrEqual(0.5);
    // this signal has a peak-to-loudness ratio (about 17 dB) that cannot reach -14 LUFS under -2.1 dBTP at the default -6 dBFS
    // ceiling: the adaptive pre-limiter lowers it until loudnorm's prediction fits
    expect(master.preLimiter.adaptive).toBe(true);
    expect(master.preLimiter.steps).toBeGreaterThanOrEqual(1);
    expect(master.preLimiter.predictedTpDb).toBeLessThanOrEqual(-2.2);
    expect(master.preLimiter.limit).toBeLessThan(0.5);
    expect(master.preLimiter.limit).toBeGreaterThanOrEqual(0.0625);
  });

  it('keeps the master true peak under the -2.1 dBTP target (AAC then adds about 0.5 dB)', () => {
    expect(master.loudness.truePeak).toBeLessThanOrEqual(-1.8);
  });

  it('writes a master that is exactly totalSamples long (stereo, 48 kHz)', async () => {
    expect((await decodeToF32(masterWav, { channels: 2 })).length).toBe(2 * programme.totalSamples);
    const info = (await streams(masterWav))[0];
    expect(info).toMatchObject({ codec_name: 'pcm_s24le', sample_rate: '48000', channels: 2 });
    const { audio: seconds } = await probeDurations(masterWav);
    expect(seconds).toBeCloseTo(SECONDS, 6);
  });

  it('measureLoudness agrees with the numbers masterAudio reported', async () => {
    expect(await measureLoudness(masterWav)).toEqual(master.loudness);
  });

  it('muxes the muted video with the master: video copied, |video - audio| <= 1 frame, true peak <= -1.0 dBTP', async () => {
    const out = path.join(dir, 'final.mp4');
    expect(await muxFinal({ video, masterWav, out })).toBe(out);

    const info = await streams(out);
    expect(info.map((s) => s.codec_name).sort()).toEqual(['aac', 'h264']);
    expect(info.find((s) => s.codec_type === 'audio')).toMatchObject({ sample_rate: '48000', channels: 2 });
    const boxes = topLevelBoxes(out);
    expect(boxes.indexOf('moov')).toBeGreaterThanOrEqual(0);
    expect(boxes.indexOf('moov')).toBeLessThan(boxes.indexOf('mdat')); // +faststart

    const qa = await qaAudio(out);
    expect(qa.diags.filter((d) => d.level === 'error')).toEqual([]);
    expect(qa.ok).toBe(true);
    expect(qa.syncDiffFrames).toBeLessThanOrEqual(1);
    expect(qa.videoSeconds).toBeCloseTo(programme.totalFrames / FPS, 6);
    expect(Math.abs(qa.loudness.integrated + 14)).toBeLessThanOrEqual(1.0);
    expect(qa.loudness.truePeak).toBeLessThanOrEqual(-1.0);
  });

  it('copies the video stream bit for bit', async () => {
    const out = path.join(dir, 'copied.mp4');
    await muxFinal({ video, masterWav, out });
    const frameHash = async (file: string): Promise<string> => {
      const { stdout } = await ffmpeg(['-i', file, '-map', '0:v', '-c', 'copy', '-f', 'md5', '-']);
      return stdout.toString('utf8').trim();
    };
    expect(await frameHash(out)).toBe(await frameHash(video));
  });

  it('adds an optional soft mov_text subtitle track and leaves the video and audio alone', async () => {
    const srt = path.join(dir, 'subs.srt');
    writeFileSync(srt, '1\n00:00:00,000 --> 00:00:02,000\nHello there\n');
    const out = path.join(dir, 'subbed.mp4');
    await muxFinal({ video, masterWav, srt, out });
    const info = await streams(out);
    expect(info.map((s) => s.codec_name).sort()).toEqual(['aac', 'h264', 'mov_text']);
    expect((await qaAudio(out)).ok).toBe(true);
  });

  it('a pre-limiter 1 dB lower (the QA retry) still masters linear and lowers the ceiling', async () => {
    const retry = await masterAudio({ stems, totalSamples: programme.totalSamples, out: path.join(dir, 'master-retry.wav'), preLimiterTrimDb: -1 });
    expect(retry.normalizationType).toBe('linear');
    expect(Math.abs(retry.loudness.integrated + 14)).toBeLessThanOrEqual(0.5);
    expect(retry.preLimiter.limitDbfs).toBeLessThan(master.preLimiter.limitDbfs - 0.5); // aimed 1 dB lower
    expect(retry.loudness.truePeak).toBeLessThanOrEqual(master.loudness.truePeak + 0.2);
  });

  it('the preview mix is fast, 16-bit and exactly the programme length', async () => {
    const out = path.join(dir, 'preview.wav');
    const started = performance.now();
    const result = await previewMix({ stems, totalSamples: programme.totalSamples, out });
    const elapsedMs = performance.now() - started;
    expect(result).toEqual({ file: out, totalSamples: programme.totalSamples });
    expect(elapsedMs).toBeLessThan(8000);
    expect((await streams(out))[0]).toMatchObject({ codec_name: 'pcm_s16le', sample_rate: '48000', channels: 2 });
    const samples = await decodeToF32(out, { channels: 2 });
    expect(samples).toHaveLength(2 * programme.totalSamples);
    expect(peakDb(samples)).toBeLessThanOrEqual(-1); // limited at -6 dBFS, then +4 dB
    expect(peakDb(samples)).toBeGreaterThan(-12);
  });

  it('QA catches a mix that is off target and a video that does not match the audio length', async () => {
    // unmastered preview (about -20 LUFS) muxed against a video that is one second too long
    const quiet = path.join(dir, 'quiet.wav');
    await ffmpeg(['-i', path.join(dir, 'preview.wav'), '-af', 'volume=-8dB', quiet]);
    const longVideo = path.join(dir, 'long.mp4');
    await syntheticVideo(longVideo, programme.totalFrames + 30);
    const out = path.join(dir, 'bad.mp4');
    await muxFinal({ video: longVideo, masterWav: quiet, out });
    const qa = await qaAudio(out);
    expect(qa.ok).toBe(false);
    expect(qa.diags.map((d) => d.code)).toEqual(expect.arrayContaining(['LOUDNESS_OFF', 'AV_SYNC']));
    expect(qa.syncDiffFrames).toBeGreaterThan(25);
  });
});

describe.skipIf(!FFMPEG_AVAILABLE)('FakeTts lines through the whole audio chain (ffmpeg)', () => {
  it('synthesize -> plan -> stems -> master -> mux -> QA passes the gates', async () => {
    const dir = dirs.make();
    const cacheDir = path.join(dir, 'cache');
    const engine = new FakeTts();
    const voice = narratorVoice();
    const texts = [
      'Every law starts as an idea, and ideas need a champion.',
      'A member of Congress writes it down and introduces the bill.',
      'Committees study it, change it, and vote on whether it moves forward.',
      'Then the whole chamber debates, amends, and votes.',
      'If both chambers agree, the president signs it, or vetoes it.',
      'That is how a bill becomes a law.',
    ];
    const facts = await Promise.all(texts.map((text, i) => synthesizeLine({ engine, text, voice, seed: `line${i}`, cacheDir })));

    // lay the lines out one after another on whole frames, 20 frames apart (the compiler's job in the real pipeline)
    let frame = 15;
    const narration = facts.map((f, i) => {
      const clipFrame = frame;
      frame += Math.ceil(f.samples / SPF) + 20;
      return { line: `l${i}`, cast: 'narrator', file: f.pcm, offset: clipFrame * SPF, length: f.samples, gainDb: Math.max(-8, Math.min(8, -20 - f.rmsDb)) };
    });
    const totalFrames = frame + 30;
    const bed = path.join(dir, 'bed.wav');
    writeFileSync(bed, wavBytes(synthPad(SR * 6), 2));
    const spans = narration.map((n) => ({ from: n.offset / SPF, to: n.offset / SPF + Math.ceil(n.length / SPF) }));
    const audio: AudioPlan = {
      totalSamples: totalFrames * SPF,
      narration,
      music: [{ asset: 'music.test', file: bed, from: 0, to: totalFrames, gainDb: 0, loop: 'xfade', xfadeFrames: 24, fadeInFrames: 15, fadeOutFrames: 30, duck: true }],
      duck: duckPointsFor(spans, totalFrames),
      sfx: [],
      master: { lufs: -14, tp: -1.5 },
    };
    const { files } = await buildStems({ audio, totalFrames, outDir: path.join(dir, 'stems'), generatedDir: dir });
    const wav = path.join(dir, 'master.wav');
    const master = await masterAudio({ stems: files, totalSamples: audio.totalSamples, out: wav });
    expect(master.normalizationType).toBe('linear');
    expect(Math.abs(master.loudness.integrated + 14)).toBeLessThanOrEqual(0.5);

    const video = path.join(dir, 'video.mp4');
    await syntheticVideo(video, totalFrames);
    const out = path.join(dir, 'final.mp4');
    await muxFinal({ video, masterWav: wav, out });
    const qa = await qaAudio(out);
    expect(qa.diags.filter((d) => d.level === 'error')).toEqual([]);
    expect(qa.syncDiffFrames).toBeLessThanOrEqual(1);
  }, 120_000);
});

describe.skipIf(!FFMPEG_AVAILABLE)('mastering edge cases (ffmpeg)', () => {
  const frames = 150; // 5 s
  const total = frames * SPF;

  function stemsOf(dir: string, narration: Float32Array, music: Float32Array, sfx: Float32Array): StemFiles {
    const files = { narration: path.join(dir, 'n.f32'), music: path.join(dir, 'm.f32'), sfx: path.join(dir, 's.f32') };
    for (const [file, data] of [[files.narration, narration], [files.music, music], [files.sfx, sfx]] as const) {
      writeFileSync(file, Buffer.from(data.buffer, data.byteOffset, data.byteLength));
    }
    return files;
  }

  it('refuses a silent mix with a clear message', async () => {
    const dir = dirs.make();
    const stems = stemsOf(dir, new Float32Array(total), new Float32Array(2 * total), new Float32Array(total));
    await expect(masterAudio({ stems, totalSamples: total, out: path.join(dir, 'm.wav') })).rejects.toThrow(/silent/);
    expect(existsSync(path.join(dir, 'm.wav'))).toBe(false);
  });

  it('falls back to plain gain + limiter when loudnorm cannot reach linear mode, and says so', async () => {
    // a near-silent tone with a few full-scale clicks: even the lowest pre-limiter ceiling (-24 dBFS) leaves a peak-to-loudness
    // ratio of more than 40 dB, so loudnorm must refuse linear mode whatever the planner does
    const dir = dirs.make();
    const narration = Float32Array.from({ length: total }, (_, i) => Math.sin((2 * Math.PI * 440 * i) / SR) * 0.001);
    for (let k = 0; k < 8; k++) narration[(10 + k * 18) * SPF] = 1;
    const stems = stemsOf(dir, narration, new Float32Array(2 * total), new Float32Array(total));
    const result = await masterAudio({ stems, totalSamples: total, out: path.join(dir, 'm.wav') });
    expect(result.method).toBe('gain-limit');
    expect(result.normalizationType).not.toBe('linear');
    expect(result.diags.map((d) => d.code)).toEqual(['LOUDNORM_NOT_LINEAR']);
    expect(result.preLimiter.limit).toBe(0.0625); // the planner went as low as it may
    expect(result.loudness.truePeak).toBeLessThanOrEqual(-1.0); // the limiter still holds the true-peak line
    expect(result.loudness.integrated).toBeGreaterThan(-20);
    expect((await decodeToF32(path.join(dir, 'm.wav'), { channels: 2 })).length).toBe(2 * total);
  });

  it('masters a steady tone in linear mode straight away (no adaptive steps needed)', async () => {
    const dir = dirs.make();
    const tone = Float32Array.from({ length: total }, (_, i) => Math.sin((2 * Math.PI * 440 * i) / SR) * 0.1);
    const stems = stemsOf(dir, tone, new Float32Array(2 * total), new Float32Array(total));
    const result = await masterAudio({ stems, totalSamples: total, out: path.join(dir, 'm.wav') });
    expect(result).toMatchObject({ method: 'linear', normalizationType: 'linear' });
    expect(result.preLimiter).toMatchObject({ adaptive: false, steps: 0, limit: 0.5 });
    expect(Math.abs(result.loudness.integrated + 14)).toBeLessThanOrEqual(0.5);
  });

  it('leaves no temporary files next to the master', async () => {
    const dir = dirs.make();
    const speech = Float32Array.from({ length: total }, (_, i) => Math.sin((2 * Math.PI * 200 * i) / SR) * (0.1 + 0.08 * Math.sin((2 * Math.PI * 3 * i) / SR)));
    const stems = stemsOf(dir, speech, new Float32Array(2 * total), new Float32Array(total));
    const out = path.join(dir, 'out', 'm.wav');
    mkdirSync(path.dirname(out), { recursive: true });
    await masterAudio({ stems, totalSamples: total, out });
    expect(readdirSync(path.dirname(out))).toEqual(['m.wav']);
  });
});

describe.skipIf(!FFMPEG_AVAILABLE)('decoding (ffmpeg)', () => {
  it('decodes a WAV to mono or stereo f32 at 48 kHz, resampling and mixing as asked', async () => {
    const dir = dirs.make();
    const tone = Float32Array.from({ length: 24_000 }, (_, i) => Math.sin((2 * Math.PI * 440 * i) / 24_000) * 0.5);
    const mono24k = path.join(dir, 'mono24k.wav');
    writeFileSync(mono24k, wavBytes(tone, 1, 24_000));
    const asMono = await decodeToF32(mono24k);
    expect(Math.abs(asMono.length - 48_000)).toBeLessThanOrEqual(2); // 1 s at 48 kHz (the resampler may add a filter tail sample or two)
    expect(rmsDb(asMono)).toBeCloseTo(-9.03, 0);
    const asStereo = await decodeToF32(mono24k, { channels: 2 });
    expect(asStereo.length).toBe(2 * asMono.length);
    expect(asStereo[2 * 1000]).toBe(asStereo[2 * 1000 + 1]); // mono is duplicated to both channels
  });

  it('reports a missing file and a missing tool clearly', async () => {
    await expect(decodeToF32('/nonexistent/file.wav')).rejects.toThrow(/ffmpeg exited/);
    await expect(decodeToF32('/nonexistent/file.wav', { tools: { ffmpeg: '/nonexistent/ffmpeg-binary' } })).rejects.toThrow(/not found/);
  });
});

const CATALOG_AUDIO_READY = existsSync(path.join(defaultGeneratedDir(), 'audio', 'music.calm_1.wav'));
if (!CATALOG_AUDIO_READY) console.warn('[audio tests] packages/catalog/generated/audio is missing (run `pnpm catalog:build`): the catalog audio test is SKIPPED');

describe.skipIf(!FFMPEG_AVAILABLE || !CATALOG_AUDIO_READY)('catalog audio (generated by pnpm catalog:build)', () => {
  it('builds stems from the real procedural bed and sfx: onset lines up, pad is cross-faded to fill 40 s', async () => {
    const catalog = catalogView(loadCatalog());
    const music = catalog.music('music.calm_1');
    const pop = catalog.sfx('sfx.pop');
    const frames = 1200; // 40 s: the 24 s bed must loop
    const audio: AudioPlan = {
      totalSamples: frames * SPF,
      narration: [],
      music: [{ asset: music.id, file: music.file, from: 0, to: frames, gainDb: 0, loop: 'xfade', xfadeFrames: 48, fadeInFrames: 15, fadeOutFrames: 45, duck: false }],
      duck: [],
      sfx: [{ asset: pop.id, file: pop.file, offset: 300 * SPF, gainDb: 0, src: 's1.1.1' }],
      master: { lufs: -14, tp: -1.5 },
    };
    const stems = await renderStems({ audio, totalFrames: frames, generatedDir: defaultGeneratedDir() });
    expect(stems.music).toHaveLength(2 * frames * SPF);
    expect(stems.diags).toEqual([]);
    expect(rmsDb(stems.music.subarray(2 * 100 * SPF, 2 * 600 * SPF))).toBeCloseTo(-28, 0);
    // the cross-faded seam (24 s - 1.6 s = 22.4 s) stays at the same level as the rest of the bed
    const seam = Math.round((24 - 1.6) * SR);
    expect(Math.abs(rmsDb(stems.music.subarray(2 * seam, 2 * (seam + 4800))) - rmsDb(stems.music.subarray(2 * (seam - 48_000), 2 * (seam - 43_200))))).toBeLessThan(2.5);
    expect(peakDb(stems.sfx)).toBeCloseTo(-12, 1);
    // the pop is placed so that its file start is at the offset; its audible onset follows after onsetMs
    const first = stems.sfx.findIndex((v) => Math.abs(v) > 0.01);
    expect(first).toBeGreaterThanOrEqual(300 * SPF);
    expect(first).toBeLessThan(300 * SPF + Math.round((pop.onsetMs + 20) * (SR / 1000)));
  }, 60_000);
});
