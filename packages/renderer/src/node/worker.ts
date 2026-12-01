// Render worker: runs in its OWN Node process so Chrome's memory is isolated, a render can be cancelled by killing the process,
// and rendering could use a different Node (LTS) if Node 26 ever misbehaves. Protocol: argv[2] = path to a JSON job file;
// stdout = one JSON object per line: {event:'progress'|'done'|'error', ...}. Nothing else is written to stdout.
//   node packages/renderer/src/node/worker.ts <job.json>
import { readFileSync } from 'node:fs';
import { ResolvedTimelineSchema, type FormatId } from '@ideareel/contracts';
import { checkTimeline } from './check.ts';
import { renderVideo } from './render.ts';

interface BaseJob {
  repoRoot: string;
  timelinePath: string;
  browserExecutable?: string | null;
}
export interface RenderJob extends BaseJob {
  kind: 'render';
  format: FormatId;
  quality: 'draft' | 'final';
  out: string;
  frameRange?: [number, number];
  concurrency?: number | null;
  captions?: boolean;
}
export interface CheckJobFile extends BaseJob {
  kind: 'check';
  formats: FormatId[];
  outDir: string;
  contactSheet?: boolean;
  shotIds?: string[];
}
export type WorkerJob = RenderJob | CheckJobFile;

const emit = (o: Record<string, unknown>): void => void process.stdout.write(`${JSON.stringify(o)}\n`);

async function main(): Promise<void> {
  const jobPath = process.argv[2];
  if (!jobPath) throw new Error('usage: worker.ts <job.json>');
  const job = JSON.parse(readFileSync(jobPath, 'utf8')) as WorkerJob;
  const timeline = ResolvedTimelineSchema.parse(JSON.parse(readFileSync(job.timelinePath, 'utf8')));

  if (job.kind === 'render') {
    const result = await renderVideo({
      repoRoot: job.repoRoot,
      timeline,
      format: job.format,
      quality: job.quality,
      out: job.out,
      ...(job.frameRange ? { frameRange: job.frameRange } : {}),
      ...(job.concurrency ? { concurrency: job.concurrency } : {}),
      ...(job.browserExecutable !== undefined ? { browserExecutable: job.browserExecutable } : {}),
      ...(job.captions !== undefined ? { captions: job.captions } : {}),
      onProgress: (p) => emit({ event: 'progress', format: job.format, ...p }),
    });
    emit({ event: 'done', kind: 'render', format: job.format, ...result });
  } else {
    const result = await checkTimeline({
      repoRoot: job.repoRoot,
      timeline,
      formats: job.formats,
      outDir: job.outDir,
      ...(job.contactSheet !== undefined ? { contactSheet: job.contactSheet } : {}),
      ...(job.shotIds ? { shotIds: job.shotIds } : {}),
      ...(job.browserExecutable !== undefined ? { browserExecutable: job.browserExecutable } : {}),
    });
    emit({ event: 'done', kind: 'check', ...result });
  }
}

main().catch((e: unknown) => {
  emit({ event: 'error', message: e instanceof Error ? e.message : String(e) });
  process.exitCode = 1;
});
