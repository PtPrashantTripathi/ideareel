// Size gate run by `pnpm verify`: no committed file over 1 MB, golden stills (fixtures/stills) under 300 KB each.
// Weights, venvs, node_modules, stems and videos never belong in git (they are ignored directories).
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const IGNORED_DIRS = new Set([
  '.git', 'node_modules', 'Kokoro-82M', '.ideareel', 'videos', '.pnpm-store', '.pnpm-cache', 'generated', 'coverage', 'dist', 'user-assets',
]);

export interface Limits {
  maxBytes: number;
  stillsMaxBytes: number;
}
export const DEFAULT_LIMITS: Limits = { maxBytes: 1024 * 1024, stillsMaxBytes: 300 * 1024 };

export interface LargeFile {
  file: string;
  bytes: number;
  limit: number;
}

export function findLargeFiles(root: string, limits: Limits = DEFAULT_LIMITS): LargeFile[] {
  const found: LargeFile[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name)) walk(full);
      } else if (entry.isFile()) {
        const rel = path.relative(root, full).split(path.sep).join('/');
        const limit = rel.startsWith('fixtures/stills/') ? limits.stillsMaxBytes : limits.maxBytes;
        let bytes: number;
        try {
          bytes = statSync(full).size;
        } catch {
          continue; // unreadable (e.g. the owner's .env inside a sandbox): gitignored files are not this gate's business
        }
        if (bytes > limit) found.push({ file: rel, bytes, limit });
      }
    }
  };
  walk(root);
  return found;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const large = findLargeFiles(root);
  if (large.length > 0) {
    for (const f of large) console.error(`too large: ${f.file} is ${f.bytes} bytes (limit ${f.limit})`);
    process.exit(1);
  }
  console.log('check-large-files: ok');
}
