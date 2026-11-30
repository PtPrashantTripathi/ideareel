#!/usr/bin/env node
// Run with: pnpm ideareel <command>   (Node executes this TypeScript file directly; there is no build step.)
import { Command } from 'commander';
import { repoRootFrom } from './config.ts';
import { formatChecks, runDoctor } from './doctor.ts';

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
    const checks = await runDoctor({ root: repoRootFrom() });
    console.log(options.json ? JSON.stringify({ checks }, null, 2) : formatChecks(checks));
    // Exit code 6 = environment/prerequisite missing (see docs/CLI.md).
    process.exitCode = checks.some((c) => c.required && c.status === 'fail') ? 6 : 0;
  });

await program.parseAsync(process.argv);
