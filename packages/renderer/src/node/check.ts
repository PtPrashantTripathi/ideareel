import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import type { FormatId, ResolvedTimeline } from '@ideareel/contracts';
import { staticLayoutIssues } from '../engine/audit.ts';
import type { LayoutIssue } from '../layout/report.ts';
import { renderSettledStills, type StillRecord, type StillsJob } from './stills.ts';

export interface CheckJob extends Omit<StillsJob, 'scale'> {
  /** also write a contact sheet PNG per format (needs ffmpeg) */
  contactSheet?: boolean;
}

export interface CheckResult {
  issues: LayoutIssue[];
  stills: StillRecord[];
  contactSheets: Partial<Record<FormatId, string>>;
}

/** Static audit first (instant), then the settled stills of every shot in every format with overflow detection. */
export async function checkTimeline(job: CheckJob): Promise<CheckResult> {
  const issues: LayoutIssue[] = staticLayoutIssues(job.timeline);
  const { stills, issues: rendered } = await renderSettledStills({ ...job, scale: 0.5 });
  issues.push(...rendered);
  const contactSheets: Partial<Record<FormatId, string>> = {};
  if (job.contactSheet) {
    for (const format of job.formats) {
      const sheet = makeContactSheet(path.join(job.outDir, format), path.join(job.outDir, `contact-sheet.${format}.png`), format);
      if (sheet) contactSheets[format] = sheet;
    }
  }
  return { issues, stills, contactSheets };
}

/** Tile every settled still of a format into one PNG with ffmpeg (no libass/drawtext needed). Returns the path, or null if there is nothing to tile. */
export function makeContactSheet(dir: string, out: string, format: FormatId): string | null {
  if (!existsSync(dir)) return null;
  const count = readdirSync(dir).filter((f) => f.endsWith('.png')).length;
  if (count === 0) return null;
  const columns = format === 'landscape' ? Math.min(3, count) : Math.min(5, count);
  const rows = Math.ceil(count / columns);
  const cell = format === 'landscape' ? 640 : 270;
  const r = spawnSync(
    'ffmpeg',
    ['-hide_banner', '-nostats', '-y', '-pattern_type', 'glob', '-i', path.join(dir, '*.png'), '-vf', `scale=${cell}:-1,tile=${columns}x${rows}:padding=8:color=0x20242f`, '-frames:v', '1', out],
    { encoding: 'utf8' },
  );
  return r.status === 0 ? out : null;
}

export type { ResolvedTimeline };
