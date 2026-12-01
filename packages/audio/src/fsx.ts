import { randomBytes } from 'node:crypto';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Atomic file output: every artifact is written to a sibling temp name and renamed into place, so readers (and a crashed run)
// never observe a half-written cache entry, stem or master. The temp keeps the real extension so ffmpeg can pick a muxer from it.

/** A unique sibling path of `file` (same directory and extension): `master.wav` -> `master.tmp-1a2b3c4d.wav`. */
export function tempSibling(file: string): string {
  const ext = path.extname(file);
  return `${file.slice(0, file.length - ext.length)}.tmp-${randomBytes(4).toString('hex')}${ext}`;
}

/** Make sure the directory of `file` exists. */
export function ensureDirOf(file: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
}

/** Write bytes to `file` atomically (temp + rename). Creates parent directories. */
export function writeFileAtomic(file: string, data: string | Uint8Array): void {
  ensureDirOf(file);
  const temp = tempSibling(file);
  try {
    writeFileSync(temp, data);
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** Let `produce` write to a temp sibling of `file`, then rename it into place; the temp is removed if `produce` throws. */
export async function produceAtomic<T>(file: string, produce: (tempFile: string) => Promise<T>): Promise<T> {
  ensureDirOf(file);
  const temp = tempSibling(file);
  try {
    const result = await produce(temp);
    renameSync(temp, file);
    return result;
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}
