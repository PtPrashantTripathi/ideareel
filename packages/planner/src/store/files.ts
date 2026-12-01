import { randomBytes } from 'node:crypto';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Atomic file output for everything the planner persists (project files and replay-cache entries): written to a unique sibling
// temp name and renamed into place, so a reader, a second process or a crashed run never observes a half-written file.
// Synchronous on purpose: a sync write cannot interleave with another task of this process, so concurrent scene calls that
// finish at the same moment still produce whole, ordered files.

/** Write text to `file` atomically (temp + rename), creating parent directories. */
export function writeFileAtomic(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp-${randomBytes(4).toString('hex')}`;
  try {
    writeFileSync(temp, text);
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** Pretty JSON (2 spaces) with a trailing newline, written atomically: the format of every planner artifact. */
export function writeJsonAtomic(file: string, value: unknown): void {
  writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
}
