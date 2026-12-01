import { readFileSync } from 'node:fs';
import { realDirectory, regularFileInside } from './fsx.ts';
import type { WebResponse } from './types.ts';

// The page itself: exactly four files, chosen from a fixed table. It is a whitelist, not a directory lookup: whatever else ends up in the
// static directory (a draft, a backup, a dot file, a symlink) is never served, and there is no directory listing. The file is still
// resolved through realpath, so a symlink named like one of the four cannot point outside the directory either.

interface PageFile {
  file: string;
  type: string;
}

const INDEX: PageFile = { file: 'index.html', type: 'text/html; charset=utf-8' };

/** URL path -> file. `/index.html` is the same document as `/`. */
const PAGE = new Map<string, PageFile>([
  ['/', INDEX],
  ['/index.html', INDEX],
  ['/app.js', { file: 'app.js', type: 'text/javascript; charset=utf-8' }],
  ['/style.css', { file: 'style.css', type: 'text/css; charset=utf-8' }],
  ['/favicon.svg', { file: 'favicon.svg', type: 'image/svg+xml' }],
]);

/** The four are tens of KB; a file this large is not the page. */
const MAX_PAGE_BYTES = 8 * 1024 * 1024;

/** The page file served at `pathname` (already decoded, e.g. "/app.js"), or null when that is not one of the four or the file is missing. */
export function servePage(staticDir: string, pathname: string): WebResponse | null {
  const entry = PAGE.get(pathname);
  const root = realDirectory(staticDir);
  if (entry === undefined || root === null) return null;
  const found = regularFileInside(root, entry.file);
  if (found === null || found.size > MAX_PAGE_BYTES) return null;
  try {
    return { status: 200, headers: { 'content-type': entry.type }, body: readFileSync(found.file) };
  } catch {
    return null;
  }
}
