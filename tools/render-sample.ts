// Dev tool: render the renderer's built-in sample timeline through the real worker path (check stills + contact sheets + both videos).
//   node tools/render-sample.ts [--videos]      (outside the Claude Code sandbox: local port + Chrome)
// Output goes to .ideareel/dev/sample/. Use it to look at templates while developing them.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sampleTimeline } from '../packages/renderer/src/index.ts';
import { spawnWorker } from '../packages/renderer/src/node/index.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, '.ideareel', 'dev', 'sample');
mkdirSync(out, { recursive: true });
const timelinePath = path.join(out, 'timeline.json');
writeFileSync(timelinePath, JSON.stringify(sampleTimeline()));

const check = await spawnWorker(
  { kind: 'check', repoRoot: root, timelinePath, formats: ['landscape', 'portrait'], outDir: path.join(out, 'check'), contactSheet: true },
  { jobDir: path.join(out, 'jobs') },
);
console.log('check:', JSON.stringify({ issues: check.issues, stills: (check.stills as unknown[]).length, contactSheets: check.contactSheets }, null, 1));

if (process.argv.includes('--videos')) {
  for (const format of ['landscape', 'portrait'] as const) {
    const done = await spawnWorker(
      { kind: 'render', repoRoot: root, timelinePath, format, quality: 'final', out: path.join(out, `${format}.mp4`) },
      { jobDir: path.join(out, 'jobs') },
    );
    console.log(`render ${format}:`, JSON.stringify({ frames: done.frames, ms: done.ms }));
  }
}
