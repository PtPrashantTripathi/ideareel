import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { startWebServer } from '@ideareel/web';
import type { Context } from '../context.ts';
import { hasAnthropicKey } from '../env.ts';
import { CliError, EXIT } from '../errors.ts';
import type { LlmMode } from '../llm.ts';

// `ideareel web`: the local page. The server is bound to 127.0.0.1 and every request needs the one-time token in the printed link; it runs the
// other CLI commands as child processes, so the page can do exactly what the terminal can and nothing more.

export async function runWeb(ctx: Context, opts: { port?: number | undefined; llm: LlmMode }): Promise<void> {
  const token = randomBytes(24).toString('base64url');
  const bin = path.join(ctx.repoRoot, 'packages', 'cli', 'src', 'bin.ts');
  let server;
  try {
    server = await startWebServer({
      repoRoot: ctx.repoRoot,
      host: '127.0.0.1',
      port: opts.port ?? 0,
      token,
      // children inherit the environment (the API key from .env included) and the chosen model mode
      cli: { node: process.execPath, script: bin, env: { ...process.env, IDEAREEL_LLM: opts.llm } },
      info: {
        engines: ['kokoro', 'say'],
        anthropicKeyPresent: opts.llm !== 'live' || hasAnthropicKey(),
        limits: { minS: ctx.config.duration.minS, maxS: ctx.config.duration.maxS, defaultS: ctx.config.duration.defaultS },
        model: ctx.config.llm.model,
        maxCostUsd: ctx.config.llm.maxCostUsd,
        confirmAboveUsd: ctx.config.llm.confirmAboveUsd,
      },
      onError: (e) => console.error(`web: ${e instanceof Error ? e.message : String(e)}`),
    });
  } catch (e) {
    throw new CliError(`could not start the web server: ${e instanceof Error ? e.message : String(e)}\n(inside the Claude Code sandbox local ports are blocked: run this outside it)`, EXIT.environment);
  }
  ctx.say(`ideareel is running. Open this private link in your browser (it contains this session's key):\n\n  ${server.url}/?token=${token}\n`);
  if (opts.llm === 'mock') ctx.say('demo mode: a built-in sample storyboard answers every request, so no API key is needed (the video is about the sample, not your idea).');
  else if (!hasAnthropicKey()) ctx.say('no ANTHROPIC_API_KEY found: you can browse, edit and render existing videos, but writing a new one needs the key (or run with --llm mock).');
  ctx.say('Press Ctrl+C to stop.');
  await new Promise<void>((resolve) => {
    const stop = (): void => resolve();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
  await server.close();
}
