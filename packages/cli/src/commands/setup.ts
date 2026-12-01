import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { isHeadlessShellInstalled } from '@ideareel/renderer/node';
import { requestApproval, type ApprovalRequest } from '../approval.ts';
import type { Context } from '../context.ts';
import { CliError, EXIT } from '../errors.ts';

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

// ---------------------------------------------------------------- setup voice

/** The python the venv is built from: plain `python` when it is 3.10-3.12 (Kokoro's supported range), else a python3.12. */
export function findPython(): string | null {
  for (const candidate of ['python', '/opt/homebrew/bin/python3.12', '/usr/local/bin/python3.12', 'python3.12']) {
    const r = spawnSync(candidate, ['--version'], { encoding: 'utf8' });
    const minor = r.status === 0 ? /Python 3\.(\d+)\./.exec(`${r.stdout}${r.stderr}`)?.[1] : undefined;
    if (minor !== undefined && Number(minor) >= 10 && Number(minor) <= 12) return candidate;
  }
  return null;
}

/** A usable local clone of hexgrad/Kokoro-82M (with `git lfs pull` done: the weights file is real, not a pointer). */
function isModelDir(dir: string): boolean {
  const weights = path.join(dir, 'kokoro-v1_0.pth');
  return existsSync(path.join(dir, 'config.json')) && existsSync(weights) && statSync(weights).size > 1_000_000;
}

/** --model-dir, else a clone the owner left in the repository folder or in ~/.ideareel. */
export function findModelDir(ctx: Context, explicit?: string): string | null {
  const candidates = [explicit, path.join(ctx.repoRoot, 'Kokoro-82M'), path.join(ctx.home, 'Kokoro-82M'), path.join(ctx.home, 'models', 'Kokoro-82M')];
  for (const c of candidates) if (c && isModelDir(path.resolve(c))) return path.resolve(c);
  if (explicit) throw new CliError(`${explicit} is not a complete Kokoro-82M clone (it needs config.json and the real kokoro-v1_0.pth: run \`git lfs pull\` inside it)`, EXIT.environment);
  return null;
}

export function voiceApproval(ctx: Context, modelDir: string | null): ApprovalRequest {
  const venv = path.join(ctx.home, 'venv');
  return {
    what: modelDir
      ? `install the local Kokoro voice: a Python 3.12 virtual environment (PyTorch and Kokoro); the model is taken from your local clone ${modelDir}`
      : 'install the local Kokoro voice: a Python 3.12 virtual environment (PyTorch and Kokoro) and the Kokoro-82M model with eight voices',
    why: 'it gives natural-sounding narration for free and on this machine, with exact word timings (macOS "say" is only a draft voice)',
    size: modelDir ? 'about 1.2 GB for the Python environment (PyTorch and libraries); the model is not downloaded again' : 'about 1.5 to 2.5 GB in total (PyTorch and libraries, plus about 330 MB of model weights and voices)',
    destination: `${ctx.home} (venv, model cache, logs); nothing is installed system-wide`,
    commands: [
      `python -m venv ${venv}   (a Python 3.10-3.12)`,
      `${venv}/bin/python -m pip install -U pip`,
      `${venv}/bin/python -m pip install -r python/voice-worker/requirements.txt`,
      `${venv}/bin/python -m spacy download en_core_web_sm`,
      `${venv}/bin/python python/voice-worker/prefetch.py --home ${ctx.home}${modelDir ? ` --model-dir ${modelDir}` : ''}`,
      `${venv}/bin/python python/voice-worker/tts_worker.py --selftest`,
    ],
  };
}

function run(ctx: Context, command: string, args: string[], env: NodeJS.ProcessEnv = process.env): Promise<void> {
  ctx.say(`$ ${[command, ...args].join(' ')}`);
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { cwd: ctx.repoRoot, stdio: ctx.json ? 'ignore' : 'inherit', env });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${path.basename(command)} ${args.slice(0, 3).join(' ')} exited with code ${code}`))));
  });
}

export async function runSetupVoice(ctx: Context, opts: { yes: boolean; modelDir?: string | undefined }): Promise<void> {
  const modelDir = findModelDir(ctx, opts.modelDir);
  const venvPython = path.join(ctx.home, 'venv', 'bin', 'python');
  const worker = path.join(ctx.repoRoot, 'python', 'voice-worker');
  const installed = existsSync(venvPython) && existsSync(path.join(ctx.home, 'voice.lock.json'));
  if (!installed) {
    const python = findPython();
    if (python === null) throw new CliError('No Python 3.10-3.12 was found (`python --version`). Install one with `brew install python@3.12`, then run this again.', EXIT.environment);
    await requestApproval(voiceApproval(ctx, modelDir), { yes: opts.yes, print: (l) => ctx.say(l) });
    mkdirSync(ctx.home, { recursive: true });
    if (!existsSync(venvPython)) await run(ctx, python, ['-m', 'venv', path.join(ctx.home, 'venv')]);
    await run(ctx, venvPython, ['-m', 'pip', 'install', '-U', 'pip']);
    await run(ctx, venvPython, ['-m', 'pip', 'install', '-r', path.join(worker, 'requirements.txt')]);
    await run(ctx, venvPython, ['-m', 'spacy', 'download', 'en_core_web_sm']);
    await run(ctx, venvPython, [path.join(worker, 'prefetch.py'), '--home', ctx.home, ...(modelDir ? ['--model-dir', modelDir] : [])]);
  } else {
    // the venv is there: only the model folder may have moved or been deleted, so re-point the lock at the one found now
    const lockedDir = ((): string | null => {
      try {
        return (JSON.parse(readFileSync(path.join(ctx.home, 'voice.lock.json'), 'utf8')) as { modelDir?: string }).modelDir ?? null;
      } catch {
        return null;
      }
    })();
    if (modelDir && lockedDir !== modelDir) {
      ctx.say(`Using the Kokoro model in ${modelDir}.`);
      await run(ctx, venvPython, [path.join(worker, 'prefetch.py'), '--home', ctx.home, '--model-dir', modelDir]);
    } else if (lockedDir && !existsSync(path.join(lockedDir, 'kokoro-v1_0.pth'))) {
      throw new CliError(`The Kokoro model folder ${lockedDir} is gone. Clone it again (git lfs is installed), for example:\n  git clone --depth 1 https://huggingface.co/hexgrad/Kokoro-82M ${path.join(ctx.home, 'models', 'Kokoro-82M')}\nthen run this command again.`, EXIT.environment);
    } else {
      ctx.say('The Kokoro voice is already installed; running its self-test.');
    }
  }
  await run(ctx, venvPython, [path.join(worker, 'tts_worker.py'), '--selftest', '--home', ctx.home, '--device', ctx.config.voice.device]);
  ctx.say('Kokoro is ready. Try `ideareel voice --samples` to hear the voices, then use `--engine kokoro`.');
  ctx.event({ event: 'setup', what: 'voice', ok: true });
}
