import { parseFormats } from '@ideareel/contracts';
import type { StyleName } from '@ideareel/planner';
import type { Command } from 'commander';
import { makeContext } from '../context.ts';
import { resolveProject } from '../project.ts';
import { LLM_MODES, type LlmMode } from '../llm.ts';
import { CliError, EXIT } from '../errors.ts';
import { runMake, runPlan } from './plan.ts';
import { runNew, runStatus, runValidate } from './project-commands.ts';
import { runModels } from './models.ts';
import { runWeb } from './web.ts';
import { runSetupBrowser, runSetupVoice } from './setup.ts';
import { ENGINE_IDS, runCheck, runCompile, runQaCommand, runRender, runVoice, runVoiceSamples } from './stages.ts';

interface Common {
  project?: string;
  json?: boolean;
}
interface PlanOpts extends Common {
  seconds?: string;
  style?: string;
  slug?: string;
  llm?: string;
  model?: string;
  maxCost?: string;
  yes?: boolean;
  stopAfter?: string;
}
interface WithFormats extends Common {
  formats?: string;
}

/** Wire every pipeline command into the program. Planner commands (make, plan) and the web page are added as their packages land. */
export function registerCommands(program: Command): void {
  const withProject = (cmd: Command): Command => cmd.option('-p, --project <slug|path>', 'project slug or directory (default: the most recent project)').option('--json', 'machine-readable JSON-lines output');
  const llmMode = (value: string | undefined): LlmMode => {
    const mode = value ?? process.env.IDEAREEL_LLM ?? 'live';
    if (!(LLM_MODES as readonly string[]).includes(mode)) throw new CliError(`--llm must be one of ${LLM_MODES.join(', ')} (got "${mode}")`, EXIT.environment);
    return mode as LlmMode;
  };
  const seconds = (value: string | undefined): number | undefined => {
    if (value === undefined) return undefined;
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) throw new CliError(`--seconds must be a positive number (got "${value}")`, EXIT.environment);
    return n;
  };
  const style = (value: string | undefined): StyleName | undefined => {
    if (value === undefined) return undefined;
    if (value !== 'explainer' && value !== 'cartoon' && value !== 'mixed') throw new CliError(`--style must be explainer, cartoon or mixed (got "${value}")`, EXIT.environment);
    return value;
  };
  const withIdea = (cmd: Command): Command =>
    cmd
      .option('--seconds <n>', 'target length in seconds (60-180); beats any length in your words')
      .option('--style <s>', 'explainer | cartoon | mixed')
      .option('--slug <name>', 'project name (default: from the idea)')
      .option('--llm <mode>', 'live | replay | mock (default: live, or $IDEAREEL_LLM)')
      .option('--model <id>', 'model id (default: ideareel.config.json)')
      .option('--max-cost <usd>', 'stop before spending more than this')
      .option('--yes', 'approve the spend confirmation')
      .option('--json', 'machine-readable JSON-lines output');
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
    .option('--samples', 'write one sample WAV per catalog voice to listen to (no project needed)')
    .action(async (opts: Common & { engine?: string; samples?: boolean }) => {
      const ctx = makeContext(opts);
      if (opts.samples) {
        await runVoiceSamples(ctx, opts.engine ?? ctx.config.voice.engine);
        return;
      }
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

  withIdea(program.command('plan <idea>').description('Write the script and the scenes for an idea (storyboard.json + storyboard.md); no voice, no video'))
    .option('--stop-after <stage>', 'script | stage')
    .action(async (idea: string, opts: PlanOpts) => {
      const ctx = makeContext(opts);
      await runPlan(ctx, { idea, seconds: seconds(opts.seconds), style: style(opts.style), slug: opts.slug, llm: llmMode(opts.llm), model: opts.model, maxCost: opts.maxCost === undefined ? undefined : Number(opts.maxCost), yes: opts.yes === true, stopAfter: opts.stopAfter === 'script' || opts.stopAfter === 'stage' ? opts.stopAfter : undefined });
    });

  withIdea(program.command('make <idea>').description('Idea to reviewed video: plan, voice, timeline, length fit; stops at the review gate unless --render'))
    .option('--formats <list>', 'both | 16:9 | 9:16 | a comma list', 'both')
    .option('--engine <id>', 'voice engine: say | kokoro')
    .option('--voice <id>', 'narrator voice from the catalog (see `voice --samples`), e.g. voice.deep_m')
    .option('--render', 'continue through render after the review gate')
    .option('--allow-dev-voice', 'let a development voice pass the dev-voice gate when rendering')
    .action(async (idea: string, opts: PlanOpts & { formats: string; engine?: string; voice?: string; render?: boolean; allowDevVoice?: boolean }) => {
      const ctx = makeContext(opts);
      await runMake(ctx, { idea, seconds: seconds(opts.seconds), style: style(opts.style), slug: opts.slug, llm: llmMode(opts.llm), model: opts.model, maxCost: opts.maxCost === undefined ? undefined : Number(opts.maxCost), yes: opts.yes === true, formats: opts.formats, engine: opts.engine, voice: opts.voice, render: opts.render === true, allowDevVoice: opts.allowDevVoice === true });
    });

  program
    .command('models')
    .description('List the models your API key can use (free; never prints the key)')
    .option('--json', 'machine-readable JSON-lines output')
    .action(async (opts: { json?: boolean }) => {
      await runModels(makeContext(opts));
    });

  program
    .command('web')
    .description('Start the local web page (127.0.0.1 only; open the private link it prints)')
    .option('--port <n>', 'port (default: any free port)')
    .option('--llm <mode>', 'live | replay | mock (mock = demo mode without an API key)')
    .action(async (opts: { port?: string; llm?: string }) => {
      const ctx = makeContext({});
      await runWeb(ctx, { port: opts.port === undefined ? undefined : Number(opts.port), llm: llmMode(opts.llm) });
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
  setup
    .command('voice')
    .description('Install the natural local voice (Kokoro): Python venv + model, about 2 GB. Asks first')
    .option('--model-dir <path>', 'use this local clone of hexgrad/Kokoro-82M instead of downloading the model (a Kokoro-82M folder in the repo or in ~/.ideareel is found automatically)')
    .option('--yes', 'approve the download without asking (required when there is no terminal)')
    .option('--json', 'machine-readable JSON-lines output')
    .action(async (opts: { yes?: boolean; json?: boolean; modelDir?: string }) => {
      await runSetupVoice(makeContext(opts), { yes: opts.yes === true, modelDir: opts.modelDir });
    });
}
