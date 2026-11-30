// SP3 - ffmpeg stem mix + two-pass loudnorm + mux sync on SYNTHETIC audio. No network, no API, no downloads.
//
//   node spikes/sp3-mix/run.ts [--seconds 180] [--out .ideareel/spikes/mix]
//
// Follows docs/design/02-audio-timeline.md section 5 (mix and master):
//   Node builds sample-accurate raw f32le stems (narration mono, music stereo with the duck envelope baked in,
//   SFX mono, each exactly totalFrames*1600 samples) -> one ffmpeg graph (highpass, compressor, amix normalize=0,
//   pre-limiter) -> two-pass loudnorm linear to -14 LUFS / TP -1.5 -> aresample 48k -> master.wav -> mux with a
//   muted synthetic video (video copied, AAC 192k, +faststart) -> ebur128 gate on the final MP4.
//
// Pass criteria (docs/SPIKES.md): integrated -14 +/- 0.5 LU, true peak <= -1.5 dBTP, loudnorm normalization_type
// "linear", |video duration - audio duration| <= 1 frame after mux.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FPS, SPF, SR } from '../../packages/contracts/src/index.ts';

// ---------------------------------------------------------------- options

const args = process.argv.slice(2);
const opt = (name: string, fallback: string): string => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? (args[i + 1] as string) : fallback;
};
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const outDir = path.resolve(root, opt('out', '.ideareel/spikes/mix'));
const seconds = Number(opt('seconds', '180'));
const totalFrames = Math.round(seconds * FPS);
const totalSamples = totalFrames * SPF;
mkdirSync(outDir, { recursive: true });

// ---------------------------------------------------------------- small helpers

function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(20261130);
const dbToAmp = (db: number): number => 10 ** (db / 20);
const ampToDb = (a: number): number => 20 * Math.log10(Math.max(a, 1e-12));

function rmsDb(x: Float32Array, from = 0, to = x.length): number {
  let sum = 0;
  for (let i = from; i < to; i++) sum += (x[i] as number) ** 2;
  return ampToDb(Math.sqrt(sum / Math.max(1, to - from)));
}

function writeF32(file: string, x: Float32Array): void {
  writeFileSync(file, Buffer.from(x.buffer, x.byteOffset, x.byteLength));
}

interface FfResult {
  status: number;
  stderr: string;
  stdout: string;
}
function ffmpeg(ffArgs: string[]): FfResult {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-y', ...ffArgs], { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
  return { status: r.status ?? -1, stderr: (r.stderr ?? '').replace(/\r/g, '\n'), stdout: r.stdout ?? '' };
}
function ffprobe(probeArgs: string[]): string {
  const r = spawnSync('ffprobe', ['-v', 'error', ...probeArgs], { encoding: 'utf8' });
  return (r.stdout ?? '').trim();
}

function lastJsonObject(text: string): Record<string, string> {
  const start = text.lastIndexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('no JSON object found in ffmpeg output');
  return JSON.parse(text.slice(start, end + 1)) as Record<string, string>;
}

// ---------------------------------------------------------------- narration (speech-like, with level variation)

interface Span {
  from: number; // frame
  to: number; // frame (exclusive)
}

function buildLines(): Span[] {
  const lines: Span[] = [];
  let f = 15; // 0.5 s of music-only lead-in
  for (;;) {
    const frames = 90 + Math.floor(rand() * 150); // 3-8 s of speech
    if (f + frames + 45 > totalFrames) break; // keep a 1.5 s tail
    lines.push({ from: f, to: f + frames });
    f += frames + 15 + Math.floor(rand() * 20); // 0.5-1.2 s gap
  }
  return lines;
}

/** Voiced harmonics with syllabic amplitude modulation and a little fricative noise; normalised to `levelDb` RMS. */
function synthSpeech(samples: number, levelDb: number): Float32Array {
  const out = new Float32Array(samples);
  const harmonics = 10;
  const f0Base = 105 + rand() * 60;
  const syllableHz = 3.4 + rand() * 1.2;
  const phase0 = rand() * Math.PI * 2;
  let phi = 0;
  for (let i = 0; i < samples; i++) {
    const t = i / SR;
    const f0 = f0Base + 14 * Math.sin(2 * Math.PI * 0.35 * t) + 6 * Math.sin(2 * Math.PI * 2.1 * t);
    phi += (2 * Math.PI * f0) / SR;
    let v = 0;
    for (let k = 1; k <= harmonics; k++) {
      const fk = k * f0;
      const formant = 1 + 3 * Math.exp(-(((fk - 700) / 300) ** 2)) + 2 * Math.exp(-(((fk - 1500) / 400) ** 2));
      v += (formant / k) * Math.sin(k * phi);
    }
    const syl = 0.5 - 0.5 * Math.cos(2 * Math.PI * syllableHz * t + phase0);
    const word = 0.55 + 0.45 * Math.sin(2 * Math.PI * 0.9 * t + phase0 * 0.5) ** 2; // words dip every ~1 s
    const env = syl ** 1.4 * word;
    out[i] = (v * env + (rand() * 2 - 1) * 0.5 * (1 - syl) * 0.12) * 0.1;
  }
  const gain = dbToAmp(levelDb - rmsDb(out));
  for (let i = 0; i < samples; i++) out[i] = (out[i] as number) * gain;
  // 6 ms fade-in / 25 ms fade-out so clips never click (spec: per-line fades when stemmed)
  const fi = Math.round(0.006 * SR);
  const fo = Math.round(0.025 * SR);
  for (let i = 0; i < fi; i++) out[i] = (out[i] as number) * (i / fi);
  for (let i = 0; i < fo; i++) out[samples - 1 - i] = (out[samples - 1 - i] as number) * (i / fo);
  return out;
}

// ---------------------------------------------------------------- duck envelope (Node-computed; to be promoted to packages/audio)

interface DuckCfg {
  depthDb: number;
  preFrames: number;
  releaseFrames: number;
  mergeFrames: number;
}
const DUCK: DuckCfg = { depthDb: -8, preFrames: 5, releaseFrames: 12, mergeFrames: 24 };

/** Piecewise-linear (frame, dB<=0) breakpoints: 0 dB, ramp to depth just before speech, hold, release after. */
function buildDuck(spans: Span[], cfg: DuckCfg): [number, number][] {
  const merged: Span[] = [];
  for (const s of [...spans].sort((a, b) => a.from - b.from)) {
    const last = merged[merged.length - 1];
    if (last && s.from - last.to < cfg.mergeFrames) last.to = Math.max(last.to, s.to);
    else merged.push({ ...s });
  }
  const pts: [number, number][] = [[0, 0]];
  for (const s of merged) {
    const start = Math.max(0, s.from - cfg.preFrames);
    pts.push([start, 0], [s.from, cfg.depthDb], [s.to, cfg.depthDb], [Math.min(totalFrames, s.to + cfg.releaseFrames), 0]);
  }
  pts.push([totalFrames, 0]);
  // strictly increasing frames (collapse duplicates, keep the later value)
  const out: [number, number][] = [];
  for (const p of pts) {
    const prev = out[out.length - 1];
    if (prev && prev[0] === p[0]) prev[1] = p[1];
    else out.push(p);
  }
  return out;
}

/** Per-sample linear gain from dB breakpoints (interpolated linearly in dB). */
function envelopeGain(points: [number, number][], samples: number): Float32Array {
  const g = new Float32Array(samples);
  let seg = 0;
  for (let i = 0; i < samples; i++) {
    const frame = i / SPF;
    while (seg < points.length - 2 && frame >= (points[seg + 1] as [number, number])[0]) seg++;
    const [f0, d0] = points[seg] as [number, number];
    const [f1, d1] = points[Math.min(seg + 1, points.length - 1)] as [number, number];
    const u = f1 === f0 ? 0 : Math.min(1, Math.max(0, (frame - f0) / (f1 - f0)));
    g[i] = dbToAmp(d0 + (d1 - d0) * u);
  }
  return g;
}

// ---------------------------------------------------------------- music and sfx stems

function buildMusic(duckGain: Float32Array): Float32Array {
  const out = new Float32Array(totalSamples * 2); // interleaved stereo
  const notes = [220, 277.18, 329.63, 440];
  const fadeIn = 15 * SPF;
  const fadeOut = 45 * SPF;
  for (let i = 0; i < totalSamples; i++) {
    const t = i / SR;
    let l = 0;
    let r = 0;
    for (let n = 0; n < notes.length; n++) {
      const f = notes[n] as number;
      const trem = 0.7 + 0.3 * Math.sin(2 * Math.PI * (0.13 + 0.04 * n) * t);
      l += trem * Math.sin(2 * Math.PI * f * t);
      r += trem * Math.sin(2 * Math.PI * f * 1.002 * t + 0.4);
    }
    const fade = Math.min(1, i / fadeIn) * Math.min(1, (totalSamples - i) / fadeOut);
    const g = (duckGain[i] as number) * fade;
    out[2 * i] = l * g;
    out[2 * i + 1] = r * g;
  }
  return out;
}

function buildSfx(): Float32Array {
  const out = new Float32Array(totalSamples);
  const popLen = Math.round(0.14 * SR);
  for (let at = 20; at < totalFrames - 30; at += 450 + Math.floor(rand() * 120)) {
    const base = at * SPF;
    for (let i = 0; i < popLen && base + i < totalSamples; i++) {
      const t = i / SR;
      const sweep = 880 * Math.exp(-6 * t) + 300;
      out[base + i] = (out[base + i] as number) + Math.sin(2 * Math.PI * sweep * t) * Math.exp(-28 * t);
    }
  }
  // scale so SFX peaks sit around -12 dBFS (spec: SFX peaks about -12 dBFS)
  let peak = 0;
  for (let i = 0; i < totalSamples; i++) peak = Math.max(peak, Math.abs(out[i] as number));
  const gain = dbToAmp(-12) / Math.max(peak, 1e-9);
  for (let i = 0; i < totalSamples; i++) out[i] = (out[i] as number) * gain;
  return out;
}

// ---------------------------------------------------------------- build stems

console.log(`SP3: ${seconds} s programme = ${totalFrames} frames = ${totalSamples} samples/channel (${SPF} samples per frame)`);
const t0 = Date.now();

const lines = buildLines();
const narration = new Float32Array(totalSamples);
for (const line of lines) {
  const levelDb = -20 + (rand() * 6 - 3); // after the pipeline's per-line RMS match, lines still differ a little
  const clip = synthSpeech((line.to - line.from) * SPF, levelDb);
  narration.set(clip, line.from * SPF); // offsets are always whole frames: divisible by 1600
}
const duckPoints = buildDuck(lines, DUCK);
const duckGain = envelopeGain(duckPoints, totalSamples);
let music = buildMusic(duckGain);
// bring the (un-ducked) music bed to about -28 dBFS RMS in speech-free regions as the spec's stem target
const musicGainDb = -28 - rmsDb(music, 0, Math.min(music.length, 15 * SPF * 2));
const mg = dbToAmp(musicGainDb);
for (let i = 0; i < music.length; i++) music[i] = (music[i] as number) * mg;
const sfx = buildSfx();

const files = {
  narration: path.join(outDir, 'narration.f32'),
  music: path.join(outDir, 'music.f32'),
  sfx: path.join(outDir, 'sfx.f32'),
  master: path.join(outDir, 'master.wav'),
  video: path.join(outDir, 'video.mp4'),
  final: path.join(outDir, 'out.mp4'),
};
writeF32(files.narration, narration);
writeF32(files.music, music);
writeF32(files.sfx, sfx);
console.log(`stems built in ${((Date.now() - t0) / 1000).toFixed(1)} s: ${lines.length} lines, duck points ${duckPoints.length}, narration RMS ${rmsDb(narration).toFixed(1)} dBFS`);
music = new Float32Array(0); // release memory

// ---------------------------------------------------------------- ffmpeg: measure, normalise, mux, gate

const inputs = [
  '-f', 'f32le', '-ar', '48000', '-ac', '1', '-i', files.narration,
  '-f', 'f32le', '-ar', '48000', '-ac', '2', '-i', files.music,
  '-f', 'f32le', '-ar', '48000', '-ac', '1', '-i', files.sfx,
];
// Master true-peak target. AAC encoding adds ~0.5 dB of intersample peak, so aiming the WAV master at -2.1 dBTP
// lands the final MP4 near -1.6 (the QA gate only fails above -1.0).
const LUFS_TARGET = -14;
const TP_TARGET = -2.1;
const MIX = (limit: number): string =>
  '[0:a]highpass=f=70,acompressor=threshold=0.1:ratio=2.5:attack=10:release=150,pan=stereo|c0=c0|c1=c0[n];' +
  '[2:a]pan=stereo|c0=c0|c1=c0[s];' +
  `[n][1:a][s]amix=inputs=3:normalize=0:duration=longest:dropout_transition=0,alimiter=limit=${limit.toFixed(4)}:level=0:attack=5:release=50[mix]`;

const results: Record<string, unknown> = { seconds, totalFrames, totalSamples, lines: lines.length };

function measurePass(limit: number): Record<string, string> {
  const p = ffmpeg([...inputs, '-filter_complex', `${MIX(limit)};[mix]loudnorm=I=${LUFS_TARGET}:TP=${TP_TARGET}:LRA=11:print_format=json[o]`, '-map', '[o]', '-f', 'null', '-']);
  if (p.status !== 0) throw new Error(`loudnorm measurement failed:\n${p.stderr.slice(-2000)}`);
  return lastJsonObject(p.stderr);
}

// pass 1: measure with a moderate pre-limiter ceiling (-6 dBFS)
let limit = 0.5;
let m = measurePass(limit);
results.pass1 = m;

// Linear loudnorm only engages when the required gain does not push the true peak over the target; otherwise
// ffmpeg silently falls back to dynamic mode (which can pump on speech). So lower the pre-limiter ceiling to
// exactly what linear mode needs, then re-measure: ceiling = TP target - required gain - 0.4 dB margin.
const requiredGainDb = LUFS_TARGET - Number(m.input_i);
const predictedTp = Number(m.input_tp) + requiredGainDb;
let adaptiveLimit = false;
if (predictedTp > TP_TARGET - 0.1) {
  limit = Math.min(0.5, Math.max(0.0625, dbToAmp(TP_TARGET - requiredGainDb - 0.4)));
  m = measurePass(limit);
  adaptiveLimit = true;
}
results.adaptiveLimiter = { used: adaptiveLimit, requiredGainDb, predictedTpDb: predictedTp, limit, limitDbfs: ampToDb(limit), pass1b: m };

// pass 2: linear normalisation, back to 48k, exactly totalSamples long
const p2graph =
  `${MIX(limit)};[mix]loudnorm=I=${LUFS_TARGET}:TP=${TP_TARGET}:LRA=11:measured_I=${m.input_i}:measured_LRA=${m.input_lra}:measured_TP=${m.input_tp}:` +
  `measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true:print_format=json,aresample=48000,` +
  `apad=whole_len=${totalSamples},atrim=end_sample=${totalSamples}[o]`;
const p2 = ffmpeg([...inputs, '-filter_complex', p2graph, '-map', '[o]', '-c:a', 'pcm_s24le', files.master]);
if (p2.status !== 0) throw new Error(`loudnorm pass 2 failed:\n${p2.stderr.slice(-2000)}`);
const p2json = lastJsonObject(p2.stderr);
results.pass2 = p2json;

// a muted synthetic video of exactly totalFrames frames (the real pipeline muxes the Remotion render here)
const v = ffmpeg(['-f', 'lavfi', '-i', `color=c=0x203040:s=320x180:r=${FPS}`, '-frames:v', String(totalFrames), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', files.video]);
if (v.status !== 0) throw new Error(`video synth failed:\n${v.stderr.slice(-1500)}`);

const mux = ffmpeg(['-i', files.video, '-i', files.master, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2', '-movflags', '+faststart', files.final]);
if (mux.status !== 0) throw new Error(`mux failed:\n${mux.stderr.slice(-1500)}`);

function measure(file: string): { lufs: number; truePeak: number; lra: number } {
  const g = ffmpeg(['-i', file, '-vn', '-af', 'ebur128=peak=true', '-f', 'null', '-']);
  const summary = g.stderr.slice(g.stderr.lastIndexOf('Integrated loudness'));
  const num = (re: RegExp): number => {
    const hit = re.exec(summary)?.[1];
    if (hit === undefined) throw new Error(`could not parse ebur128 summary (${re})`);
    return Number(hit);
  };
  return { lufs: num(/I:\s+(-?[\d.]+) LUFS/), truePeak: num(/Peak:\s+(-?[\d.]+) dBFS/), lra: num(/LRA:\s+(-?[\d.]+) LU/) };
}
const masterM = measure(files.master);
const finalM = measure(files.final);
results.master = masterM;
results.final = finalM;

const vDur = Number(ffprobe(['-select_streams', 'v:0', '-show_entries', 'stream=duration', '-of', 'csv=p=0', files.final]));
const aDur = Number(ffprobe(['-select_streams', 'a:0', '-show_entries', 'stream=duration', '-of', 'csv=p=0', files.final]));
const nbFrames = Number(ffprobe(['-select_streams', 'v:0', '-count_frames', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', files.final]));
const moov = ffprobe(['-show_entries', 'format=format_name', '-of', 'csv=p=0', files.final]);
results.durations = { video: vDur, audio: aDur, diffFrames: Math.abs(vDur - aDur) * FPS, videoFrames: nbFrames };

// ---------------------------------------------------------------- side checks recorded in the design: 192 kHz loudnorm output, amultiply fallback

const lnTest = ffmpeg(['-f', 'lavfi', '-i', 'sine=f=440:sample_rate=48000:duration=2', '-af', 'loudnorm=I=-14:TP=-1.5:LRA=11', path.join(outDir, 'loudnorm-rate.wav')]);
const loudnormRate = lnTest.status === 0 ? Number(ffprobe(['-select_streams', 'a:0', '-show_entries', 'stream=sample_rate', '-of', 'csv=p=0', path.join(outDir, 'loudnorm-rate.wav')])) : null;
const amTest = ffmpeg(['-f', 'lavfi', '-i', 'sine=f=440:sample_rate=48000:duration=1', '-f', 'lavfi', '-i', 'aevalsrc=0.5:s=48000:d=1', '-filter_complex', '[0:a][1:a]amultiply,volumedetect[o]', '-map', '[o]', '-f', 'null', '-']);
const amMax = /max_volume:\s+(-?[\d.]+) dB/.exec(amTest.stderr)?.[1];
results.sideChecks = { loudnormOutputSampleRate: loudnormRate, amultiplyStatus: amTest.status, amultiplyMaxVolumeDb: amMax ? Number(amMax) : null };

// ---------------------------------------------------------------- verdict

const checks = [
  { name: 'integrated loudness within -14 +/- 0.5 LU (final MP4)', ok: Math.abs(finalM.lufs + 14) <= 0.5, got: `${finalM.lufs} LUFS` },
  { name: 'true peak <= -1.5 dBTP (final MP4, strict SP3 criterion)', ok: finalM.truePeak <= -1.5, got: `${finalM.truePeak} dBTP` },
  { name: 'true peak <= -1.0 dBTP (QA gate threshold)', ok: finalM.truePeak <= -1.0, got: `${finalM.truePeak} dBTP` },
  { name: 'loudnorm pass 2 normalization_type is linear', ok: p2json.normalization_type === 'linear', got: String(p2json.normalization_type) },
  { name: '|video - audio duration| <= 1 frame', ok: Math.abs(vDur - aDur) * FPS <= 1, got: `${(Math.abs(vDur - aDur) * FPS).toFixed(2)} frames` },
  { name: 'video has exactly totalFrames frames', ok: nbFrames === totalFrames, got: `${nbFrames} of ${totalFrames}` },
  { name: 'MP4 container (mov/mp4)', ok: /mp4/.test(moov), got: moov },
  { name: 'loudnorm output rate is 192 kHz (then resampled)', ok: loudnormRate === 192000, got: String(loudnormRate) },
  { name: 'amultiply fallback halves the amplitude (-6 dB)', ok: amMax !== undefined && Math.abs(Number(amMax) - (-18.06 - 6.02)) < 1.0, got: String(amMax) },
] as const;

results.checks = checks;
writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(results, null, 2));
console.log('\nSP3 results');
for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}  -> ${c.got}`);
console.log(`\npass1 measured: I=${m.input_i} LUFS, LRA=${m.input_lra} LU, TP=${m.input_tp} dBTP, thresh=${m.input_thresh}, offset=${m.target_offset}`);
console.log(`pass2: output_i=${p2json.output_i}, output_tp=${p2json.output_tp}, type=${p2json.normalization_type}`);
console.log(`master.wav: ${masterM.lufs} LUFS, TP ${masterM.truePeak}, LRA ${masterM.lra}; out.mp4: ${finalM.lufs} LUFS, TP ${finalM.truePeak}, LRA ${finalM.lra}`);
console.log(`result written to ${path.relative(root, path.join(outDir, 'result.json'))} (${((Date.now() - t0) / 1000).toFixed(1)} s total)`);

// The SP3 criteria are the first five checks; the rest are informational side checks.
const spPass = checks.slice(0, 2).every((c) => c.ok) && checks.slice(3, 6).every((c) => c.ok);
console.log(spPass ? '\nSP3: PASS' : '\nSP3: FAIL (see docs/SPIKES.md for the fallback)');
process.exitCode = spPass ? 0 : 1;
