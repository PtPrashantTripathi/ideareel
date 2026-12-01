import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { FormatId, ResolvedTimeline } from '@ideareel/contracts';
import { openBrowser, renderStill, selectComposition } from '@remotion/renderer';
import { assertSceneArithmetic } from '../engine/scenes.ts';
import { settledFrame } from '../engine/settled.ts';
import { parseLayoutLine, type LayoutIssue } from '../layout/report.ts';
import { assertBrowserAvailable, browserChoice } from './browser.ts';
import { ensureBundle } from './bundle.ts';

export interface StillsJob {
  repoRoot: string;
  timeline: ResolvedTimeline;
  formats: FormatId[];
  outDir: string;
  browserExecutable?: string | null;
  /** 1 = full resolution; contact sheets are fine at 0.5 */
  scale?: number;
  /** restrict to these shot ids (default: every shot) */
  shotIds?: string[];
}

export interface StillRecord {
  shotId: string;
  format: FormatId;
  frame: number;
  file: string;
}

const COMPOSITION: Record<FormatId, string> = { landscape: 'Landscape', portrait: 'Portrait' };

/**
 * Render the SETTLED frame of every shot in every requested format with ONE shared browser, collecting the layout events
 * (overflow etc.) the templates log. This is the engine of `ideareel check` and of the contact sheet.
 */
export async function renderSettledStills(job: StillsJob): Promise<{ stills: StillRecord[]; issues: LayoutIssue[] }> {
  assertSceneArithmetic(job.timeline);
  const choice = browserChoice(job.browserExecutable);
  assertBrowserAvailable(job.repoRoot, choice);
  const { serveUrl } = await ensureBundle({ repoRoot: job.repoRoot });

  const issues: LayoutIssue[] = [];
  const stills: StillRecord[] = [];
  const seen = new Set<string>();
  const browser = await openBrowser('chrome', { ...choice, chromiumOptions: {}, logLevel: 'error' } as never);
  try {
    for (const format of job.formats) {
      const inputProps = { timeline: job.timeline, format, view: { captions: true } };
      const composition = await selectComposition({ serveUrl, id: COMPOSITION[format], inputProps, puppeteerInstance: browser, ...choice, logLevel: 'error' });
      mkdirSync(path.join(job.outDir, format), { recursive: true });
      let n = 0;
      for (let si = 0; si < job.timeline.scenes.length; si++) {
        const scene = job.timeline.scenes[si]!;
        for (let hi = 0; hi < scene.shots.length; hi++) {
          const shot = scene.shots[hi]!;
          n++;
          if (job.shotIds && !job.shotIds.includes(shot.id)) continue;
          const frame = settledFrame(job.timeline, si, hi);
          const file = path.join(job.outDir, format, `${String(n).padStart(3, '0')}-${shot.id}.png`);
          await renderStill({
            composition,
            serveUrl,
            output: file,
            frame,
            inputProps,
            imageFormat: 'png',
            puppeteerInstance: browser,
            ...(job.scale ? { scale: job.scale } : {}),
            ...choice,
            logLevel: 'error',
            onBrowserLog: (log) => {
              const issue = parseLayoutLine(log.text);
              if (!issue) return;
              const key = `${issue.code}|${issue.shotId}|${issue.format}|${issue.slot ?? ''}`;
              if (!seen.has(key)) {
                seen.add(key);
                issues.push(issue);
              }
            },
          });
          stills.push({ shotId: shot.id, format, frame, file });
        }
      }
    }
  } finally {
    await browser.close({ silent: true });
  }
  return { stills, issues };
}
