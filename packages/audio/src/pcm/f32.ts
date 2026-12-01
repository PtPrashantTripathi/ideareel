import { readFileSync } from 'node:fs';
import { writeFileAtomic } from '../fsx.ts';

// Raw f32le is the only audio interchange format between Node and ffmpeg (no WAV library, no header parsing).
// Platforms we run on (arm64, x64) are little-endian, which is what `-f f32le` means, so typed-array bytes ARE the file bytes.

/** The bytes of `samples` without copying. */
export function f32ToBuffer(samples: Float32Array): Buffer {
  return Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
}

/** Copy bytes into a fresh, aligned Float32Array. Throws when the byte count is not a whole number of samples. */
export function bufferToF32(bytes: Uint8Array): Float32Array {
  if (bytes.byteLength % 4 !== 0) throw new Error(`f32le data must be a multiple of 4 bytes (got ${bytes.byteLength})`);
  const out = new Float32Array(bytes.byteLength / 4);
  new Uint8Array(out.buffer).set(bytes);
  return out;
}

export function readF32(file: string): Float32Array {
  return bufferToF32(readFileSync(file));
}

/** Atomic (temp + rename): a crashed run never leaves a truncated stem behind. */
export function writeF32(file: string, samples: Float32Array): void {
  writeFileAtomic(file, f32ToBuffer(samples));
}
