import { existsSync } from 'node:fs';
import path from 'node:path';

// Which browser renders. Decision (SP2, docs/DECISIONS.md): Remotion's pinned Chrome Headless Shell is the default (about 9x faster
// than a normal Chrome here); an installed Chrome works as a slower fallback when render.browserExecutable names it.
// Remotion would download the shell silently on first use; we refuse to, because downloads need the owner's approval
// (`ideareel setup browser` asks first).

export type BrowserChoice =
  | { chromeMode: 'headless-shell' }
  | { chromeMode: 'chrome-for-testing'; browserExecutable: string };

export function browserChoice(browserExecutable: string | null | undefined): BrowserChoice {
  return browserExecutable ? { chromeMode: 'chrome-for-testing', browserExecutable } : { chromeMode: 'headless-shell' };
}

/** Where `remotion browser ensure` puts the pinned shell for this repo (it lives inside the renderer package's node_modules). */
export function headlessShellDir(repoRoot: string): string {
  return path.join(repoRoot, 'packages', 'renderer', 'node_modules', '.remotion', 'chrome-headless-shell');
}

export function isHeadlessShellInstalled(repoRoot: string): boolean {
  return existsSync(headlessShellDir(repoRoot));
}

/** Throws a helpful error when the chosen browser is not available, instead of letting Remotion start a surprise download. */
export function assertBrowserAvailable(repoRoot: string, choice: BrowserChoice): void {
  if (choice.chromeMode === 'headless-shell') {
    if (!isHeadlessShellInstalled(repoRoot)) {
      throw new Error('Chrome Headless Shell is not installed. Run `pnpm ideareel setup browser` (it asks first; about 140 MB), or set render.browserExecutable to an installed Chrome.');
    }
  } else if (!existsSync(choice.browserExecutable)) {
    throw new Error(`render.browserExecutable does not exist: ${choice.browserExecutable}`);
  }
}
