import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { bundle } from '@remotion/bundler';

// The Remotion bundle is built ONCE per source hash and reused by every render and both formats: the timeline goes in as input
// props, so the bundle contains no per-video data. It lives in the repo's .ideareel/cache (never $TMPDIR: a temp bundle vanished
// mid-render in a reported Remotion issue).

const SOURCE_ROOTS = ['packages/renderer/src', 'packages/contracts/src'];
const EXTRA_FILES = ['packages/catalog/generated/browser.ts', 'pnpm-lock.yaml'];

function walk(dir: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node' && entry.name !== 'node_modules') walk(full, out); // src/node never enters the browser bundle
    } else if (/\.(ts|tsx|css|json)$/.test(entry.name)) out.push(full);
  }
}

/** Hash of everything that can change the bundle's output. */
export function bundleSourceHash(repoRoot: string): string {
  const files: string[] = [];
  for (const root of SOURCE_ROOTS) walk(path.join(repoRoot, root), files);
  for (const extra of EXTRA_FILES) if (existsSync(path.join(repoRoot, extra))) files.push(path.join(repoRoot, extra));
  const hash = createHash('sha256');
  for (const file of files.sort()) {
    hash.update(path.relative(repoRoot, file));
    hash.update('\0');
    hash.update(readFileSync(file));
    hash.update('\0');
  }
  return hash.digest('hex');
}

export interface EnsureBundleOptions {
  repoRoot: string;
  onProgress?: (percent: number) => void;
}

/** Returns the serve URL (a directory) of an up-to-date bundle, building it only when the sources changed. */
export async function ensureBundle(opts: EnsureBundleOptions): Promise<{ serveUrl: string; cached: boolean; hash: string }> {
  const hash = bundleSourceHash(opts.repoRoot).slice(0, 16);
  const outDir = path.join(opts.repoRoot, '.ideareel', 'cache', 'bundle', hash);
  if (existsSync(path.join(outDir, 'index.html'))) return { serveUrl: outDir, cached: true, hash };
  mkdirSync(outDir, { recursive: true });
  const serveUrl = await bundle({
    entryPoint: path.join(opts.repoRoot, 'packages', 'renderer', 'src', 'entry.ts'),
    outDir,
    ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
  });
  return { serveUrl, cached: false, hash };
}
