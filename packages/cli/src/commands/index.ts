import { parseFormats } from '@ideareel/contracts';
import type { Command } from 'commander';
import { makeContext } from '../context.ts';
import { resolveProject } from '../project.ts';
import { runNew, runStatus, runValidate } from './project-commands.ts';
import { runSetupBrowser } from './setup.ts';
import { ENGINE_IDS, runCheck, runCompile, runQaCommand, runRender, runVoice } from './stages.ts';

interface Common {
  project?: string;
  json?: boolean;
}
interface WithFormats extends Common {
  formats?: string;
}

/** Wire every pipeline command into the program. Planner commands (make, plan) and the web page are added as their packages land. */
export function registerCommands(program: Command): void {
  const withProject = (cmd: Command): Command => cmd.option('-p, --project <slug|path>', 'project slug or directory (default: the most recent project)').option('--json', 'machine-readable JSON-lines output');
  const withFormats = (cmd: Command): Command => withProject(cmd).option('--formats <list>', 'both | 16:9 | 9:16 | a comma list', 'both');

  program
    .command('new <slug>')
    .description('Create a project (videos/<date>-<slug>/) from a storyboard file')
    .requiredOption('--from <storyboard.json>', 'storyboard to copy into the new project')
    .option('--json', 'machine-readable JSON-lines output')
    .action((slug: string, opts: { from: string; json?: boolean }) => {
      runNew(makeContext(opts), slug, opts.from);
    });

  withProject(program.command('validate').description('Validate storyboard.json against the catalog (layers L1-L5); exit code 2 on errors')).action((opts: Common) => {
    const ctx = makeContext(opts);
    const outcome = runValidate(ctx, resolveProject(ctx.repoRoot, opts.project));
    process.exitCode = outcome.ok ? 0 : 2;
  });

  withProject(program.command('status').description('Show which stages of a project exist and whether they are stale')).action((opts: Common) => {
    const ctx = makeContext(opts);
    runStatus(ctx, resolveProject(ctx.repoRoot, opts.project));
  });

  withProject(program.command('voice').description('Synthesize every line (cached per line) and write facts.json'))
    .option('--engine <id>', `voice engine: ${ENGINE_IDS.join(' | ')} (default: from ideareel.config.json)`)
    .action(async (opts: Common & { engine?: string }) => {
      const ctx = makeContext(opts);
      await runVoice(ctx, resolveProject(ctx.repoRoot, opts.project), { engine: opts.engine });
    });

  withProject(program.command('compile').description('Compile storyboard + facts into timeline.json (integer frames, audio is the clock)')).action((opts: Common) => {
    const ctx = makeContext(opts);
    runCompile(ctx, resolveProject(ctx.repoRoot, opts.project));
  });

  withFormats(program.command('check').description('Render the settled frame of every shot in every format; exit code 7 on overflow, overlap or missing fonts'))
    .option('--no-contact-sheet', 'skip the contact sheet PNG')
    .action(async (opts: WithFormats & { contactSheet: boolean }) => {
      const ctx = makeContext(opts);
      await runCheck(ctx, resolveProject(ctx.repoRoot, opts.project), { formats: parseFormats(opts.formats ?? 'both'), contactSheet: opts.contactSheet });
    });

  withFormats(program.command('render').description('Render the video(s): picture, mastered audio, mux, captions, credits, then the final-file QA gates'))
    .option('--draft', 'half-resolution preview (fast, no final-file QA)')
    .option('--allow-dev-voice', 'let a development voice (macOS say, fake) pass the dev-voice gate')
    .action(async (opts: WithFormats & { draft?: boolean; allowDevVoice?: boolean }) => {
      const ctx = makeContext(opts);
      await runRender(ctx, resolveProject(ctx.repoRoot, opts.project), { formats: parseFormats(opts.formats ?? 'both'), draft: opts.draft === true, allowDevVoice: opts.allowDevVoice === true });
    });

  withFormats(program.command('qa').description('Run the final-file QA gates on the rendered videos; exit code 7 when any gate fails'))
    .option('--allow-dev-voice', 'let a development voice (macOS say, fake) pass the dev-voice gate')
    .action((opts: WithFormats & { allowDevVoice?: boolean }) => {
      const ctx = makeContext(opts);
      runQaCommand(ctx, resolveProject(ctx.repoRoot, opts.project), { formats: parseFormats(opts.formats ?? 'both'), allowDevVoice: opts.allowDevVoice === true });
    });

  const setup = program.command('setup').description('One-time installs. Each one prints what it will download, how big it is and where it goes, then asks first');
  setup
    .command('browser')
    .description("Download Remotion's pinned Chrome Headless Shell, the default render browser (about 9x faster than a normal Chrome)")
    .option('--yes', 'approve the download without asking (required when there is no terminal)')
    .option('--json', 'machine-readable JSON-lines output')
    .action(async (opts: { yes?: boolean; json?: boolean }) => {
      await runSetupBrowser(makeContext(opts), { yes: opts.yes === true });
    });
}
