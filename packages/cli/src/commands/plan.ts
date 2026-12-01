import path from 'node:path';
import { parseFormats, type FormatId, type Storyboard } from '@ideareel/contracts';
import {
  CostCapError,
  PlanFailedError,
  RefusalError,
  calibrationFromFit,
  parseAsk,
  plan,
  refit,
  type Brief,
  type PlanEvent,
  type PlanOptions,
  type PlanResult,
  type PlannerDiag,
  type StyleName,
} from '@ideareel/planner';
import { requestApproval } from '../approval.ts';
import { loadCalibration, saveCalibration } from '../calibration.ts';
import { formatDiags, type Context } from '../context.ts';
import { CliError, EXIT } from '../errors.ts';
import { MOCK_SECONDS, makeLlmClient, type LlmMode } from '../llm.ts';
import { createEmptyProject, readJson, slugFromIdea, type ProjectPaths } from '../project.ts';
import { applyNarratorVoice, runCompile, runRender, runVoice } from './stages.ts';

// `plan` (idea -> storyboard) and `make` (idea -> reviewed storyboard -> voice -> timeline -> optionally video). The planner package does the
// thinking; this file is glue: the brief, the model client, the spend gate, the fit loop around voice + compile, the review gate and exit codes.

export interface PlanCommandOptions {
  idea: string;
  seconds?: number | undefined;
  style?: StyleName | undefined;
  slug?: string | undefined;
  llm: LlmMode;
  model?: string | undefined;
  maxCost?: number | undefined;
  /** approve the spend confirmation (and nothing else) */
  yes: boolean;
  stopAfter?: 'script' | 'stage' | undefined;
}

export interface MakeOptions extends PlanCommandOptions {
  formats: string;
  engine?: string | undefined;
  /** narrator voice id (catalog), e.g. voice.deep_m; overrides the one the planner chose */
  voice?: string | undefined;
  /** continue through render after the review gate */
  render: boolean;
  allowDevVoice: boolean;
}

/** A deliberately generous price before the first call (a real 9-scene run on Opus 4.5 cost $0.14): $0.30 for the script plus $0.10 per scene on Opus, Sonnet half. */
export function estimateRunUsd(brief: Brief, model: string): number {
  const opus = 0.3 + 0.1 * brief.budget.sceneCount;
  return /sonnet/i.test(model) ? opus / 2 : opus;
}

function describePlanEvent(e: PlanEvent): string | null {
  if (e.event === 'plan' && e.status === 'start') return `  ${e.stage}${e.scene ? ` ${e.scene}` : ''}${e.detail ? `: ${e.detail}` : ''} ...`;
  if (e.event === 'plan' && e.status === 'done' && e.stage !== 'stage' && e.stage !== 'fit') return `  ${e.stage} done${e.detail ? ` (${e.detail})` : ''}`;
  return null;
}

interface Prepared {
  project: ProjectPaths;
  brief: Brief;
  opts: PlanOptions;
  engine: string;
  mode: LlmMode;
}

async function prepare(ctx: Context, o: PlanCommandOptions, engineFlag: string | undefined): Promise<Prepared> {
  const engine = engineFlag ?? ctx.config.voice.engine;
  const mockSeconds = o.llm === 'mock' && o.seconds === undefined ? MOCK_SECONDS : o.seconds;
  const brief = parseAsk({ idea: o.idea, ask: o.idea, ...(mockSeconds === undefined ? {} : { seconds: mockSeconds }), ...(o.style === undefined ? {} : { style: o.style }) }, loadCalibration(ctx.repoRoot, engine));
  if (brief.clamped) ctx.say(`note: videos run 60 to 180 s, so I will make ${brief.targetSeconds} s`);
  const model = o.model ?? ctx.config.llm.model;
  const maxCostUsd = o.maxCost ?? ctx.config.llm.maxCostUsd;

  const llm = await makeLlmClient(ctx, o.llm);
  if (o.llm === 'live') {
    const estimate = estimateRunUsd(brief, model);
    ctx.say(`estimated cost: about $${estimate.toFixed(2)} with ${model} (the run stops at $${maxCostUsd.toFixed(2)})`);
    if (estimate > ctx.config.llm.confirmAboveUsd) {
      await requestApproval(
        { what: `call the Anthropic API (${model}) to write a ${brief.targetSeconds} s video`, why: 'the planner writes the script and the scenes', size: `about $${estimate.toFixed(2)}, capped at $${maxCostUsd.toFixed(2)}`, destination: 'api.anthropic.com (your idea and the storyboard are sent, nothing else)', commands: [`ideareel make "${o.idea.slice(0, 60)}" --yes`] },
        { yes: o.yes, print: (l) => ctx.say(l) },
      );
    }
  }

  const project = createEmptyProject(ctx.repoRoot, o.slug ?? slugFromIdea(o.idea), `make:${o.llm}`);
  ctx.event({ event: 'created', project: project.root });
  ctx.say(`project ${project.slug} (${path.relative(ctx.repoRoot, project.root)}): ${brief.targetSeconds} s ${brief.style}, about ${brief.budget.words} words in ${brief.budget.sceneCount} scenes`);
  const opts: PlanOptions = {
    brief,
    view: ctx.view(),
    llm,
    projectDir: project.root,
    model,
    effort: ctx.config.llm.effort,
    maxCostUsd,
    concurrency: ctx.config.llm.concurrency,
    ...(o.stopAfter === undefined ? {} : { stopAfter: o.stopAfter }),
    onEvent: (e) => {
      ctx.event(e);
      const line = describePlanEvent(e);
      if (line) ctx.say(line);
    },
  };
  return { project, brief, opts, engine, mode: o.llm };
}

/** Turn the planner's failures into the documented exit codes. */
function asCliError(e: unknown): never {
  if (e instanceof RefusalError) throw new CliError(`the model declined${e.scene ? ` (scene ${e.scene})` : ''}: ${e.category}. Try rephrasing the idea.`, EXIT.refusal);
  if (e instanceof CostCapError) throw new CliError(`${e.message}\nNothing more was charged; the work so far is in the project folder.`, EXIT.cost);
  if (e instanceof PlanFailedError) throw new CliError(e.message, EXIT.storyboard);
  throw e;
}

function reportPlan(ctx: Context, result: PlanResult): void {
  const shown = result.diags.filter((d: PlannerDiag) => d.level !== 'info');
  for (const line of formatDiags(shown)) ctx.say(line);
  ctx.say(`planner: ${result.status}, ${result.calls} model calls (${result.cachedCalls} from the cache), $${result.costUsd.toFixed(2)}`);
}

export async function runPlan(ctx: Context, o: PlanCommandOptions): Promise<PlanResult> {
  const { project, opts } = await prepare(ctx, o, undefined);
  let result: PlanResult;
  try {
    result = await plan(opts);
  } catch (e) {
    return asCliError(e);
  }
  reportPlan(ctx, result);
  if (result.status === 'needs_attention') process.exitCode = EXIT.storyboard;
  else if (result.status === 'failed') throw new CliError('the model did not produce a usable script (see report.json)', EXIT.storyboard);
  if (result.storyboard) ctx.say(`storyboard: ${path.relative(ctx.repoRoot, path.join(project.root, 'storyboard.md'))}`);
  return result;
}

/** Voice + compile, then up to two planner rewrites of the scenes that make the video too long or too short. */
async function fitLoop(ctx: Context, prepared: Prepared, engine: string, result: PlanResult): Promise<{ result: PlanResult; seconds: number; status: string }> {
  const { project, opts } = prepared;
  let current = result;
  for (let round = 0; ; round++) {
    await runVoice(ctx, project, { engine });
    process.exitCode = 0; // runCompile reports an out-of-range length through the exit code; the loop decides that itself
    const { timeline } = runCompile(ctx, project);
    process.exitCode = 0;
    const fit = timeline.fit;
    const seconds = timeline.totalFrames / 30;
    if (fit.status === 'ok' || round === 2) return { result: current, seconds, status: fit.status };
    ctx.say(`fit ${round + 1}/2: ${seconds.toFixed(1)} s against ${fit.targetS} s (${fit.devPct >= 0 ? '+' : ''}${fit.devPct.toFixed(0)}%): rewriting the scenes that move it`);
    const storyboard = readJson<Storyboard>(project.storyboard);
    if (prepared.mode !== 'mock') saveCalibration(ctx.repoRoot, engine, calibrationFromFit(fit, storyboard.cast));
    const next = await refit({ ...opts, fit });
    reportPlan(ctx, next);
    if (next.status === 'stopped') return { result: current, seconds, status: fit.status }; // nothing could be changed
    current = { ...next, costUsd: current.costUsd + next.costUsd, calls: current.calls + next.calls, cachedCalls: current.cachedCalls + next.cachedCalls };
  }
}

export async function runMake(ctx: Context, o: MakeOptions): Promise<void> {
  const formats: FormatId[] = parseFormats(o.formats);
  const prepared = await prepare(ctx, o, o.engine);
  const { project, opts, engine } = prepared;
  let result: PlanResult;
  try {
    result = await plan(opts);
  } catch (e) {
    return asCliError(e);
  }
  reportPlan(ctx, result);
  if (result.status === 'failed') throw new CliError('the model did not produce a usable script (see report.json)', EXIT.storyboard);
  if (result.status === 'stopped') return;
  if (result.status === 'needs_attention') {
    ctx.say(`the storyboard still has problems: edit ${path.relative(ctx.repoRoot, project.storyboard)}, then run \`ideareel voice\`, \`compile\` and \`render\` for it`);
    process.exitCode = EXIT.storyboard;
    return;
  }

  if (o.voice) applyNarratorVoice(ctx, project, o.voice);
  let fitted: Awaited<ReturnType<typeof fitLoop>>;
  try {
    fitted = await fitLoop(ctx, prepared, engine, result);
  } catch (e) {
    return asCliError(e);
  }
  const { seconds } = fitted;
  const target = prepared.brief.targetSeconds;
  const devPct = ((seconds - target) / target) * 100;
  if (prepared.mode === 'mock') {
    ctx.say(`demo mode: ${seconds.toFixed(1)} s (the built-in sample is not fitted to your length)`);
  } else if (fitted.status === 'out_of_range' || Math.abs(devPct) > 25) {
    process.exitCode = EXIT.fit;
    ctx.say(`the video is ${seconds.toFixed(1)} s against a ${target} s target and the planner could not fix it in two rounds: edit the script, then run \`voice\` and \`compile\``);
    return;
  } else if (fitted.status !== 'ok') ctx.say(`note: ${seconds.toFixed(1)} s is ${Math.abs(devPct).toFixed(0)}% ${devPct > 0 ? 'over' : 'under'} the ${target} s target (accepted: within 25%)`);

  const markdown = path.join(project.root, 'storyboard.md');
  ctx.event({ event: 'review', project: project.root, storyboard: project.storyboard, markdown, seconds, targetSeconds: target, costUsd: fitted.result.costUsd, status: 'awaiting_review' });
  ctx.say(`ready for review: ${path.relative(ctx.repoRoot, markdown)} (${seconds.toFixed(1)} s, $${fitted.result.costUsd.toFixed(2)})`);
  if (!o.render) {
    ctx.say(`next: edit storyboard.json if you like, then \`ideareel render -p ${project.slug}\``);
    return;
  }
  await runRender(ctx, project, { formats, draft: false, allowDevVoice: o.allowDevVoice || engine !== 'kokoro' });
}
