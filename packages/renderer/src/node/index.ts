// @ideareel/renderer/node - the Node side of the renderer: bundle, render, check, worker. The ONLY place that imports
// @remotion/bundler and @remotion/renderer. The CLI runs these in a worker subprocess (spawnWorker) so Chrome memory is isolated.
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { WorkerJob } from './worker.ts';

export { assertBrowserAvailable, browserChoice, headlessShellDir, isHeadlessShellInstalled } from './browser.ts';
export type { BrowserChoice } from './browser.ts';
export { bundleSourceHash, ensureBundle } from './bundle.ts';
export { checkTimeline, makeContactSheet } from './check.ts';
export type { CheckJob, CheckResult } from './check.ts';
export { renderVideo } from './render.ts';
export type { RenderQuality, RenderVideoOptions, RenderVideoResult } from './render.ts';
export { renderSettledStills } from './stills.ts';
export type { StillRecord, StillsJob } from './stills.ts';
export type { CheckJobFile, RenderJob, WorkerJob } from './worker.ts';

export interface WorkerEvent {
  event: 'progress' | 'done' | 'error';
  [key: string]: unknown;
}

/**
 * Run a job in a worker subprocess (a fresh `node` running worker.ts) and stream its JSON-line events. Resolves with the final
 * 'done' event; rejects with the worker's error message. `node` is the current executable unless `nodeBinary` says otherwise.
 */
export function spawnWorker(
  job: WorkerJob,
  opts: { jobDir: string; onEvent?: (e: WorkerEvent) => void; nodeBinary?: string },
): Promise<WorkerEvent> {
  mkdirSync(opts.jobDir, { recursive: true });
  const jobFile = path.join(opts.jobDir, `job-${job.kind}-${Date.now()}.json`);
  writeFileSync(jobFile, JSON.stringify(job));
  const worker = path.join(path.dirname(fileURLToPath(import.meta.url)), 'worker.ts');
  return new Promise((resolve, reject) => {
    const child = spawn(opts.nodeBinary ?? process.execPath, [worker, jobFile], { stdio: ['ignore', 'pipe', 'pipe'] });
    let buffer = '';
    let stderr = '';
    let done: WorkerEvent | null = null;
    let failure: string | null = null;
    child.stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString();
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        try {
          const e = JSON.parse(line) as WorkerEvent;
          opts.onEvent?.(e);
          if (e.event === 'done') done = e;
          if (e.event === 'error') failure = String(e.message);
        } catch {
          stderr += `${line}\n`; // not our protocol: keep it for the error message
        }
      }
    });
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.on('error', reject);
    child.on('close', (code) => {
      rmSync(jobFile, { force: true }); // the job file only exists to start the worker
      if (done) resolve(done);
      else reject(new Error(failure ?? `render worker exited with code ${code}${stderr ? `: ${stderr.trim().slice(-800)}` : ''}`));
    });
  });
}
