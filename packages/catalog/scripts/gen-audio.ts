// Deterministic procedural audio for the starter catalog: one music pad loop and three SFX. No downloads, no licences:
// everything here is original (CC0). Runs inside `pnpm catalog:build`; output is gitignored (packages/catalog/generated/audio).
// Pure functions (samples in, samples out) plus a tiny WAV writer, so tests can check levels without touching disk.

export const SAMPLE_RATE = 48_000;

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

export interface Pcm {
  /** Interleaved samples in [-1, 1]. */
  samples: Float32Array;
  channels: 1 | 2;
}

const TAU = Math.PI * 2;

/** Soft evolving pad (A minor 9th chord, slow tremolo, per-channel detune). Loops seamlessly: every LFO completes whole cycles. */
export function padCalm(loopSeconds = 24): Pcm {
  const n = Math.round(loopSeconds * SAMPLE_RATE);
  const out = new Float32Array(n * 2);
  const notes = [110, 164.81, 220, 261.63, 329.63, 493.88]; // A2 E3 A3 C4 E4 B4
  // A seamless loop needs EVERY oscillator (not just the LFOs) to complete a whole number of cycles per loop, so each
  // partial is quantized to the nearest integer cycle count over loopSeconds (a shift of < 1/(2*loopSeconds) Hz, inaudible).
  const q = (f: number): number => Math.round(f * loopSeconds) / loopSeconds;
  for (let i = 0; i < n; i++) {
    const t = i / SAMPLE_RATE;
    let l = 0;
    let r = 0;
    for (let k = 0; k < notes.length; k++) {
      const f = notes[k] as number;
      const lfo = 0.65 + 0.35 * Math.sin(TAU * ((k % 3) + 1) * (t / loopSeconds) + k);
      const amp = (k < 2 ? 1 : 0.55) * lfo;
      l += amp * (Math.sin(TAU * q(f) * t) + 0.25 * Math.sin(TAU * q(f * 2) * t));
      r += amp * (Math.sin(TAU * q(f * 1.0015) * t + 0.6) + 0.25 * Math.sin(TAU * q(f * 2 * 1.0015) * t + 0.6));
    }
    out[2 * i] = l;
    out[2 * i + 1] = r;
  }
  normalizePeak(out, 0.5);
  return { samples: out, channels: 2 };
}

/** Short soft pop: a quickly falling sine with a click-free attack. */
export function pop(): Pcm {
  const n = Math.round(0.16 * SAMPLE_RATE);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SAMPLE_RATE;
    const f = 280 + 760 * Math.exp(-38 * t);
    out[i] = Math.sin(TAU * f * t) * Math.exp(-26 * t) * Math.min(1, t / 0.002);
  }
  normalizePeak(out, 0.7);
  return { samples: out, channels: 1 };
}

/** Airy whoosh: band-passed noise swell and fade (seeded, so identical on every run). */
export function whoosh(): Pcm {
  const n = Math.round(0.55 * SAMPLE_RATE);
  const out = new Float32Array(n);
  const rand = mulberry32(1337);
  let lp1 = 0;
  let lp2 = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SAMPLE_RATE;
    const x = rand() * 2 - 1;
    const cutoff = 0.02 + 0.5 * Math.sin(Math.PI * Math.min(1, t / 0.55)) ** 2; // sweeps up then down
    lp1 += cutoff * (x - lp1);
    lp2 += cutoff * (lp1 - lp2);
    const env = Math.sin(Math.PI * Math.min(1, t / 0.55)) ** 1.5;
    out[i] = (lp1 - lp2) * env;
  }
  normalizePeak(out, 0.6);
  return { samples: out, channels: 1 };
}

/** Bright single bell: three inharmonic partials with exponential decay. */
export function ding(): Pcm {
  const n = Math.round(0.9 * SAMPLE_RATE);
  const out = new Float32Array(n);
  const partials: [number, number, number][] = [
    [1318.5, 1, 5],
    [2637, 0.45, 7],
    [3951, 0.2, 10],
  ];
  for (let i = 0; i < n; i++) {
    const t = i / SAMPLE_RATE;
    let v = 0;
    for (const [f, a, decay] of partials) v += a * Math.sin(TAU * f * t) * Math.exp(-decay * t);
    out[i] = v * Math.min(1, t / 0.001);
  }
  normalizePeak(out, 0.6);
  return { samples: out, channels: 1 };
}

function normalizePeak(x: Float32Array, peak: number): void {
  let max = 0;
  for (let i = 0; i < x.length; i++) max = Math.max(max, Math.abs(x[i] as number));
  const g = max > 0 ? peak / max : 1;
  for (let i = 0; i < x.length; i++) x[i] = (x[i] as number) * g;
}

export const GENERATORS: Record<string, (loopSeconds?: number) => Pcm> = {
  pad_calm: padCalm,
  pop,
  whoosh,
  ding,
};

/** 16-bit PCM WAV bytes (little-endian), 48 kHz. */
export function toWav(pcm: Pcm): Uint8Array {
  const { samples, channels } = pcm;
  const dataBytes = samples.length * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const v = new DataView(buf);
  const w = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i++) v.setUint8(offset + i, text.charCodeAt(i));
  };
  w(0, 'RIFF');
  v.setUint32(4, 36 + dataBytes, true);
  w(8, 'WAVE');
  w(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, channels, true);
  v.setUint32(24, SAMPLE_RATE, true);
  v.setUint32(28, SAMPLE_RATE * channels * 2, true);
  v.setUint16(32, channels * 2, true);
  v.setUint16(34, 16, true);
  w(36, 'data');
  v.setUint32(40, dataBytes, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i] as number));
    v.setInt16(44 + i * 2, Math.round(s * 32767), true);
  }
  return new Uint8Array(buf);
}
