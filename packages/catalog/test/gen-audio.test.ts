import { describe, expect, it } from 'vitest';
import { GENERATORS, SAMPLE_RATE, ding, padCalm, pop, toWav, whoosh } from '../scripts/gen-audio.ts';

const peak = (x: Float32Array): number => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

describe('procedural audio generators', () => {
  it('is deterministic: two runs produce identical samples', () => {
    for (const name of ['pop', 'whoosh', 'ding'] as const) {
      const g = GENERATORS[name];
      expect(g, name).toBeDefined();
      expect(g?.().samples).toEqual(g?.().samples);
    }
    expect(padCalm(2).samples).toEqual(padCalm(2).samples);
  });

  it('is peak-normalised well below clipping and non-silent', () => {
    for (const pcm of [pop(), whoosh(), ding(), padCalm(2)]) {
      const p = peak(pcm.samples);
      expect(p).toBeGreaterThan(0.3);
      expect(p).toBeLessThanOrEqual(0.71);
    }
  });

  it('produces the documented lengths and channel counts', () => {
    expect(pop().channels).toBe(1);
    expect(padCalm(2).channels).toBe(2);
    expect(padCalm(2).samples.length).toBe(2 * 2 * SAMPLE_RATE);
    expect(whoosh().samples.length).toBe(Math.round(0.55 * SAMPLE_RATE));
  });

  it('loops the pad without a click at the seam', () => {
    const { samples } = padCalm(4);
    const n = samples.length / 2;
    const first = samples[0] as number;
    const last = samples[2 * (n - 1)] as number;
    // the step across the loop point must be no bigger than a typical sample-to-sample step inside the pad
    let maxStep = 0;
    for (let i = 1; i < 4000; i++) maxStep = Math.max(maxStep, Math.abs((samples[2 * i] as number) - (samples[2 * (i - 1)] as number)));
    expect(Math.abs(first - last)).toBeLessThanOrEqual(maxStep * 1.5 + 1e-3);
  });

  it('writes a valid 16-bit PCM WAV', () => {
    const pcm = pop();
    const wav = toWav(pcm);
    const text = (a: number, b: number): string => String.fromCharCode(...wav.slice(a, b));
    const dv = new DataView(wav.buffer, wav.byteOffset);
    expect(text(0, 4)).toBe('RIFF');
    expect(text(8, 12)).toBe('WAVE');
    expect(text(36, 40)).toBe('data');
    expect(dv.getUint16(22, true)).toBe(1); // mono
    expect(dv.getUint32(24, true)).toBe(SAMPLE_RATE);
    expect(dv.getUint32(40, true)).toBe(pcm.samples.length * 2);
    expect(wav.length).toBe(44 + pcm.samples.length * 2);
  });
});
