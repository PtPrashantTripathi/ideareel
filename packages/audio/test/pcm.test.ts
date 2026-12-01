import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import fc from 'fast-check';
import { afterAll, describe, expect, it } from 'vitest';
import { SILENCE_DB, bufferToF32, dbToGain, f32ToBuffer, gainToDb, hasNonFinite, peakDb, readF32, rmsDb, trimSilence, writeF32 } from '../src/index.ts';

const near = (actual: number, expected: number, tolerance = 0.01): void => {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tolerance);
};

describe('level measurements', () => {
  it('converts between dB and linear gain', () => {
    expect(dbToGain(0)).toBe(1);
    near(dbToGain(-6.0206), 0.5, 1e-4);
    near(gainToDb(0.5), -6.0206, 1e-3);
    expect(gainToDb(0)).toBe(SILENCE_DB);
    expect(gainToDb(1e-9)).toBe(SILENCE_DB);
  });

  it('peakDb finds the largest magnitude, positive or negative', () => {
    expect(peakDb(Float32Array.from([0.1, -0.5, 0.25]))).toBeCloseTo(-6.0206, 3);
    expect(peakDb(new Float32Array(10))).toBe(SILENCE_DB);
    expect(peakDb(new Float32Array(0))).toBe(SILENCE_DB);
  });

  it('rmsDb of a constant is its level; of a square wave too', () => {
    expect(rmsDb(new Float32Array(4800).fill(0.5))).toBeCloseTo(-6.0206, 3);
    const square = Float32Array.from({ length: 4800 }, (_, i) => (i % 2 === 0 ? 0.25 : -0.25));
    expect(rmsDb(square)).toBeCloseTo(-12.0412, 3);
  });

  it('rmsDb of a full-scale sine is -3.01 dB', () => {
    const sine = Float32Array.from({ length: 48_000 }, (_, i) => Math.sin((2 * Math.PI * 1000 * i) / 48_000));
    expect(rmsDb(sine)).toBeCloseTo(-3.0103, 2);
  });

  it('the gate ignores silent blocks, so pauses do not lower the level', () => {
    const x = new Float32Array(96_000);
    x.fill(0.5, 0, 48_000); // 1 s loud, 1 s silent
    expect(rmsDb(x)).toBeCloseTo(-9.0309, 3);
    expect(rmsDb(x, { gateDb: -50 })).toBeCloseTo(-6.0206, 3);
  });

  it('the gate keeps blocks at or above it and drops blocks below it', () => {
    const quiet = new Float32Array(9600).fill(dbToGain(-60)); // below a -50 dB gate
    const loud = new Float32Array(9600).fill(dbToGain(-30));
    const x = new Float32Array(19_200);
    x.set(quiet, 0);
    x.set(loud, 9600);
    expect(rmsDb(x, { gateDb: -50 })).toBeCloseTo(-30, 2);
    expect(rmsDb(quiet, { gateDb: -50 })).toBe(SILENCE_DB); // nothing passes the gate
    expect(rmsDb(new Float32Array(0), { gateDb: -50 })).toBe(SILENCE_DB);
  });

  it('detects NaN and infinity', () => {
    expect(hasNonFinite(Float32Array.from([0, 1, 2]))).toBe(false);
    expect(hasNonFinite(Float32Array.from([0, Number.NaN]))).toBe(true);
    expect(hasNonFinite(Float32Array.from([Infinity]))).toBe(true);
  });
});

describe('trimSilence', () => {
  const loud = (n: number): Float32Array => new Float32Array(n).fill(0.1);

  it('keeps 10 ms (480 samples) of silence on both sides by default', () => {
    const x = new Float32Array(1000 + 4800 + 2000);
    x.set(loud(4800), 1000);
    const { pcm, start, end } = trimSilence(x);
    expect(start).toBe(1000 - 480);
    expect(end).toBe(1000 + 4800 + 480);
    expect(pcm.length).toBe(end - start);
    expect(pcm[480]).toBeCloseTo(0.1);
  });

  it('never reads outside the input when the audio starts at the edge', () => {
    const x = new Float32Array(2000);
    x.set(loud(500), 0);
    const { start, end } = trimSilence(x);
    expect(start).toBe(0);
    expect(end).toBe(500 + 480);
  });

  it('honours threshold and keep', () => {
    const x = new Float32Array(300);
    x[100] = 0.02; // -34 dBFS
    x[200] = 0.002; // -54 dBFS
    expect(trimSilence(x, { thresholdDb: -50, keepMs: 0 })).toMatchObject({ start: 100, end: 101 });
    expect(trimSilence(x, { thresholdDb: -60, keepMs: 0 })).toMatchObject({ start: 100, end: 201 });
    expect(trimSilence(x, { thresholdDb: -30, keepMs: 0 }).pcm.length).toBe(0); // nothing above -30 dBFS
  });

  it('returns an empty clip for all-silent input', () => {
    expect(trimSilence(new Float32Array(1000))).toEqual({ pcm: new Float32Array(0), start: 0, end: 0 });
    expect(trimSilence(new Float32Array(0)).pcm.length).toBe(0);
  });

  it('property: the trimmed clip is a contiguous slice of the input that contains every loud sample', () => {
    fc.assert(
      fc.property(fc.array(fc.float({ min: -1, max: 1, noNaN: true }), { maxLength: 3000 }), (values) => {
        const x = Float32Array.from(values);
        const { pcm, start, end } = trimSilence(x, { keepMs: 1 });
        expect(Array.from(pcm)).toEqual(Array.from(x.subarray(start, end)));
        const threshold = dbToGain(-50);
        x.forEach((v, i) => {
          if (Math.abs(v) > threshold) expect(i >= start && i < end).toBe(true);
        });
      }),
    );
  });
});

describe('f32 helpers', () => {
  const dirs: string[] = [];
  afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

  it('round-trips samples through bytes and files, little-endian', () => {
    const x = Float32Array.from([0, 0.5, -0.25, 1]);
    expect(Array.from(bufferToF32(f32ToBuffer(x)))).toEqual(Array.from(x));
    expect(f32ToBuffer(Float32Array.from([1])).readFloatLE(0)).toBe(1);
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ideareel-pcm-'));
    dirs.push(dir);
    const file = path.join(dir, 'nested', 'x.f32');
    writeF32(file, x);
    expect(readFileSync(file).length).toBe(16);
    expect(Array.from(readF32(file))).toEqual(Array.from(x));
  });

  it('rejects a byte count that is not a whole number of samples', () => {
    expect(() => bufferToF32(new Uint8Array(7))).toThrow(/multiple of 4/);
  });

  it('handles a view into a larger buffer (unaligned byteOffset)', () => {
    const backing = new Uint8Array(13);
    new DataView(backing.buffer).setFloat32(1, 0.75, true);
    expect(Array.from(bufferToF32(backing.subarray(1, 5)))).toEqual([0.75]);
  });
});
