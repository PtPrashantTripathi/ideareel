import { randomBytes } from 'node:crypto';
import { chmodSync, lstatSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// File-system helpers for paths that come from a request. Names are validated before they get here (no separators, no dot files), but the
// directory tree itself is not trusted either: a symlink planted in a project must not lead the server out of it. So every file that is
// read or served is resolved with realpath and must still be inside the directory it was looked up in.

/** The real path of a directory (symlinks resolved), or null when it does not exist or is not a directory. */
export function realDirectory(dir: string): string | null {
  try {
    const real = realpathSync(dir);
    return statSync(real).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

/** True for a directory that is itself a directory, not a symlink to one. */
export function isPlainDirectory(dir: string): boolean {
  try {
    return lstatSync(dir).isDirectory();
  } catch {
    return false;
  }
}

/**
 * A regular file at `root/...names`, with symlinks resolved. Null unless it exists, is a regular file and its real path is still
 * inside `root` (which must itself be a real path). Never throws: "no such file" and "not allowed" look the same to the caller.
 */
export function regularFileInside(root: string, ...names: string[]): { file: string; size: number; mtimeMs: number } | null {
  try {
    const realRoot = realpathSync(root);
    const real = realpathSync(path.join(realRoot, ...names));
    // the containment check is the point of this function: without it a symlink inside `root` could name any file the server can read
    if (!real.startsWith(realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep)) return null;
    const stats = statSync(real);
    return stats.isFile() ? { file: real, size: stats.size, mtimeMs: stats.mtimeMs } : null;
  } catch {
    return null;
  }
}

/** A text file's contents, or null when it is missing, outside `root`, or larger than `maxBytes`. */
export function readTextInside(root: string, maxBytes: number, ...names: string[]): string | null {
  const found = regularFileInside(root, ...names);
  if (found === null || found.size > maxBytes) return null;
  try {
    return readFileSync(found.file, 'utf8');
  } catch {
    return null;
  }
}

/** Modification time in ms, or null when the path does not exist. This is the CLI's own notion of "fresh". */
export function mtimeOf(file: string): number | null {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return null;
  }
}

/**
 * Replace `file` with `data` by writing a sibling temp file and renaming it over the original, so a reader (the CLI, or the page's next
 * fetch) never sees a half-written file and a failed write leaves the old contents untouched. Keeps the original's permission bits.
 */
export function writeFileAtomic(file: string, data: string): void {
  const temp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    writeFileSync(temp, data);
    chmodSync(temp, statSync(file).mode & 0o777); // explicitly: the mode given to writeFileSync is filtered through the umask
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}
