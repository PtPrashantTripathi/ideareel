#!/usr/bin/env node
// Run with: pnpm ideareel <command>   (Node executes this TypeScript file directly; there is no build step.)
//
// Exit codes (docs/design/04-integration.md): 0 ok | 1 unexpected | 2 storyboard needs attention | 3 model refusal | 4 duration fit failed |
// 5 cost cap | 6 environment/prerequisite missing | 7 QA or layout gate failed | 8 approval required | 130 interrupted.
import { Command } from 'commander';
import { registerCommands } from './commands/index.ts';
import { repoRootFrom } from './config.ts';
import { formatChecks, runDoctor } from './doctor.ts';
import { loadDotEnv } from './env.ts';
import { exitCodeOf } from './errors.ts';

// the owner's .env (API key) is loaded once, before any command runs; values already exported in the shell win
const dotEnv = loadDotEnv(repoRootFrom());

const program = new Command();
program
  .name('ideareel')
  .description('Idea -> 60-180 s 2D animated video (narrated explainers and character cartoons)')
  .version('0.0.0');

program
  .command('doctor')
  .description('Read-only environment checks (never installs, downloads or writes anything)')
  .option('--json', 'print the checks as JSON')
  .action(async (options: { json?: boolean }) => {
    const checks = await runDoctor({ root: repoRootFrom(), dotEnv });
    console.log(options.json ? JSON.stringify({ checks }, null, 2) : formatChecks(checks));
    process.exitCode = checks.some((c) => c.required && c.status === 'fail') ? 6 : 0;
  });

registerCommands(program);

try {
  await program.parseAsync(process.argv);
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = exitCodeOf(e);
}
