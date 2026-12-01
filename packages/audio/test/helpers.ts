import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { catalogView, loadCatalog, type VoiceManifest } from '@ideareel/catalog';
import { SPF, SR } from '@ideareel/contracts';
import type { SynthRequest, SynthResult, TtsEngine } from '../src/index.ts';

// Shared test helpers: temp dirs, a catalog voice, a counting engine, tool detection and the SP3 speech-like signal generator.

export function toolAvailable(tool: string): boolean {
  return spawnSync(tool, ['-version'], { stdio: 'ignore' }).status === 0;
}

export const FFMPEG_AVAILABLE = toolAvailable('ffmpeg') && toolAvailable('ffprobe');
if (!FFMPEG_AVAILABLE) console.warn('[audio tests] ffmpeg/ffprobe not found on PATH: the ffmpeg integration tests are SKIPPED');

/** A temp directory that the test removes in afterAll. */
export function tempDirs(): { make(prefix?: string): string; cleanup(): void } {
  const made: string[] = [];
  return {
    make: (prefix = 'ideareel-audio-test-') => {
      const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
      made.push(dir);
      return dir;
    },
    cleanup: () => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })),
  };
}

let cachedVoice: VoiceManifest | undefined;
/** voice.narrator_f from the real catalog (say: Samantha 175 wpm). */
export function narratorVoice(): VoiceManifest {
  cachedVoice ??= catalogView(loadCatalog()).voice('voice.narrator_f');
  return cachedVoice;
}

/** Wraps an engine and counts calls, so tests can prove a cache hit never reaches it. */
export class CountingEngine implements TtsEngine {
  calls = 0;
  readonly requests: SynthRequest[] = [];
  readonly id: string;
  private readonly inner: TtsEngine;
  constructor(inner: TtsEngine) {
    this.inner = inner;
    this.id = inner.id;
  }
  fingerprint(): string {
    return this.inner.fingerprint();
  }
  async synthesize(request: SynthRequest): Promise<SynthResult> {
    this.calls += 1;
    this.requests.push(request);
    return this.inner.synthesize(request);
  }
}

// ---------------------------------------------------------------- the SP3 speech-like signal

export function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const ampDb = (a: number): number => 20 * Math.log10(Math.max(a, 1e-12));

export function plainRmsDb(x: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < x.length; i++) sum += (x[i] as number) ** 2;
  return ampDb(Math.sqrt(sum / Math.max(1, x.length)));
}

/** Voiced harmonics with syllabic and word-level modulation plus fricative noise, scaled to `levelDb` RMS (same generator as spike SP3). */
export function synthSpeech(samples: number, levelDb: number, rand: () => number): Float32Array {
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
    const word = 0.55 + 0.45 * Math.sin(2 * Math.PI * 0.9 * t + phase0 * 0.5) ** 2;
    const env = syl ** 1.4 * word;
    out[i] = (v * env + (rand() * 2 - 1) * 0.5 * (1 - syl) * 0.12) * 0.1;
  }
  const gain = 10 ** ((levelDb - plainRmsDb(out)) / 20);
  for (let i = 0; i < samples; i++) out[i] = (out[i] as number) * gain;
  return out;
}

/** A stereo pad with slow tremolo, at an arbitrary level (the stems builder normalises it). */
export function synthPad(frames: number): Float32Array {
  const out = new Float32Array(frames * 2);
  const notes = [220, 277.18, 329.63, 440];
  for (let i = 0; i < frames; i++) {
    const t = i / SR;
    let l = 0;
    let r = 0;
    notes.forEach((f, n) => {
      const trem = 0.7 + 0.3 * Math.sin(2 * Math.PI * (0.13 + 0.04 * n) * t);
      l += trem * Math.sin(2 * Math.PI * f * t);
      r += trem * Math.sin(2 * Math.PI * f * 1.002 * t + 0.4);
    });
    out[2 * i] = l * 0.2;
    out[2 * i + 1] = r * 0.2;
  }
  return out;
}

/** Minimal 16-bit PCM WAV bytes (what the catalog's generator writes), so ffmpeg-decoding tests need no generated assets. */
export function wavBytes(samples: Float32Array, channels: 1 | 2, sampleRate: number = SR): Uint8Array {
  const data = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) data[i] = Math.round(Math.max(-1, Math.min(1, samples[i] as number)) * 32767);
  const bytes = new Uint8Array(44 + data.byteLength);
  const dv = new DataView(bytes.buffer);
  const tag = (offset: number, text: string): void => [...text].forEach((c, i) => dv.setUint8(offset + i, c.charCodeAt(0)));
  tag(0, 'RIFF');
  dv.setUint32(4, 36 + data.byteLength, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, channels, true);
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * channels * 2, true);
  dv.setUint16(32, channels * 2, true);
  dv.setUint16(34, 16, true);
  tag(36, 'data');
  dv.setUint32(40, data.byteLength, true);
  bytes.set(new Uint8Array(data.buffer), 44);
  return bytes;
}


// ---------------------------------------------------------------- a speech-like programme for the ffmpeg integration tests

export interface Span {
  from: number; // frame
  to: number; // frame, exclusive
}

/** Piecewise-linear duck breakpoints like the compiler emits: 5-frame pre-roll, -8 dB hold, 12-frame release, gaps under 24 frames merged. */
export function duckPointsFor(spans: Span[], totalFrames: number): [number, number][] {
  const merged: Span[] = [];
  for (const s of [...spans].sort((a, b) => a.from - b.from)) {
    const last = merged[merged.length - 1];
    if (last && s.from - last.to < 24) last.to = Math.max(last.to, s.to);
    else merged.push({ ...s });
  }
  const pts: [number, number][] = [[0, 0]];
  for (const s of merged) pts.push([Math.max(0, s.from - 5), 0], [s.from, -8], [s.to, -8], [Math.min(totalFrames, s.to + 12), 0]);
  pts.push([totalFrames, 0]);
  const out: [number, number][] = [];
  for (const p of pts) {
    const prev = out[out.length - 1];
    if (prev && prev[0] === p[0]) prev[1] = p[1];
    else out.push(p);
  }
  return out;
}

export interface Programme {
  totalFrames: number;
  totalSamples: number;
  /** Narration clips (f32 files written under `dir`) at whole-frame offsets. */
  narration: { line: string; cast: string; file: string; offset: number; length: number; gainDb: number }[];
  spans: Span[];
  duck: [number, number][];
}

/** Speech-like narration lines (3-5 s each, ~0.5-1.2 s gaps) across `seconds` of programme, written to f32 files in `dir`. */
export function speechProgramme(dir: string, seconds: number, seed = 20261130): Programme {
  const rand = mulberry32(seed);
  const totalFrames = Math.round(seconds * 30);
  const spans: Span[] = [];
  let f = 15;
  for (;;) {
    const frames = 90 + Math.floor(rand() * 60);
    if (f + frames + 45 > totalFrames) break;
    spans.push({ from: f, to: f + frames });
    f += frames + 15 + Math.floor(rand() * 20);
  }
  const narration = spans.map((s, i) => {
    const samples = synthSpeech((s.to - s.from) * SPF, -20 + (rand() * 6 - 3), rand);
    const file = path.join(dir, `line${i}.f32`);
    writeFileSync(file, Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength));
    return { line: `l${i}`, cast: 'narrator', file, offset: s.from * SPF, length: samples.length, gainDb: 0 };
  });
  return { totalFrames, totalSamples: totalFrames * SPF, narration, spans, duck: duckPointsFor(spans, totalFrames) };
}
