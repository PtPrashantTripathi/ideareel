import { spawn } from 'node:child_process';
import path from 'node:path';
import { isHeadlessShellInstalled } from '@ideareel/renderer/node';
import { requestApproval, type ApprovalRequest } from '../approval.ts';
import type { Context } from '../context.ts';

// `ideareel setup browser` - download Remotion's pinned Chrome Headless Shell, the default render browser (SP2: about 9x faster than
// a normal Chrome). It is the ONLY thing this command does, and it asks first.

export function browserApproval(repoRoot: string): ApprovalRequest {
  return {
    what: "download Remotion's pinned Chrome Headless Shell (the default render browser)",
    why: 'rendering is about 9x faster with it than with a normal Chrome (spike SP2), and the exact browser version is pinned for reproducible frames',
    size: 'about 140 MB download, 460 MB on disk',
    destination: path.join(repoRoot, 'packages', 'renderer', 'node_modules', '.remotion', 'chrome-headless-shell'),
    commands: ['cd packages/renderer && pnpm exec remotion browser ensure'],
  };
}

export async function runSetupBrowser(ctx: Context, opts: { yes: boolean }): Promise<'installed' | 'already'> {
  if (isHeadlessShellInstalled(ctx.repoRoot)) {
    ctx.say('Chrome Headless Shell is already installed.');
    return 'already';
  }
  await requestApproval(browserApproval(ctx.repoRoot), { yes: opts.yes, print: (l) => ctx.say(l) });
  await new Promise<void>((resolve, reject) => {
    const child = spawn('pnpm', ['exec', 'remotion', 'browser', 'ensure'], { cwd: path.join(ctx.repoRoot, 'packages', 'renderer'), stdio: ctx.json ? 'ignore' : 'inherit' });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`remotion browser ensure exited with code ${code}`))));
  });
  ctx.say('Chrome Headless Shell installed.');
  ctx.event({ event: 'setup', what: 'browser', ok: true });
  return 'installed';
}
