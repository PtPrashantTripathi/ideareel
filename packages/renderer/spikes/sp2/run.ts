// SP2 - render throughput on a synthetic SVG-heavy scene (two puppet-like characters, parallax background, template card, captions).
//
//   node packages/renderer/spikes/sp2/run.ts [--frames 300] [--concurrency 2,4,6,8]
//
// Measures wall time for `renderMedia` over a 300-frame sample at several concurrencies and image formats, then extrapolates to a
// 5400-frame (3 minute) render using a two-point fit (150 vs 300 frames) so Chrome start-up is separated from per-frame cost.
// Pass criteria (docs/SPIKES.md): extrapolated final <= 12 min and draft <= 5 min at the best concurrency, else apply the fallback
// (bake static layers to PNG, cut node counts, simpler backgrounds).
// Must run OUTSIDE the Claude Code sandbox (local port binding + Chrome).
import { cpus, totalmem } from 'node:os';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundle } from '@remotion/bundler';
import { renderMedia, selectComposition } from '@remotion/renderer';

const args = process.argv.slice(2);
const opt = (name: string, fallback: string): string => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? (args[i + 1] as string) : fallback;
};
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..', '..', '..');
const outDir = path.join(root, '.ideareel', 'spikes', 'remotion');
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const frames = Number(opt('frames', '300'));
// --browser shell uses Remotion's pinned Chrome Headless Shell (downloaded by `remotion browser ensure`); --browser chrome uses the installed Chrome.
const useShell = opt('browser', 'chrome') === 'shell';
const browserOpts = useShell
  ? ({ chromeMode: 'headless-shell' } as const)
  : ({ browserExecutable: chrome, chromeMode: 'chrome-for-testing' } as const);
const concurrencies = opt('concurrency', '2,4,6,8').split(',').map(Number);
const FINAL_FRAMES = 5400;
mkdirSync(outDir, { recursive: true });

console.log(`SP2 (${useShell ? 'Chrome Headless Shell' : 'installed Chrome'}): ${cpus().length} logical CPUs (${cpus()[0]?.model}), ${(totalmem() / 1024 ** 3).toFixed(0)} GB RAM, node ${process.version}`);

const serveUrl = await bundle({ entryPoint: path.join(here, 'index.ts'), outDir: path.join(root, '.ideareel', 'cache', 'bundle', 'sp2') });

interface RunOpts {
  id: 'HeavyLandscape' | 'HeavyPortrait';
  density: number;
  concurrency: number;
  imageFormat: 'jpeg' | 'png';
  jpegQuality?: number;
  frames: number;
  draft?: boolean;
}

let nodeCount = 0;
async function timed(o: RunOpts): Promise<number> {
  const inputProps = { density: o.density };
  const composition = await selectComposition({ serveUrl, id: o.id, inputProps, ...browserOpts, logLevel: 'error' });
  const t = Date.now();
  await renderMedia({
    composition,
    serveUrl,
    codec: 'h264',
    outputLocation: path.join(outDir, 'sp2-tmp.mp4'),
    inputProps,
    muted: true,
    frameRange: [0, o.frames - 1],
    concurrency: o.concurrency,
    imageFormat: o.imageFormat,
    ...(o.jpegQuality ? { jpegQuality: o.jpegQuality } : {}),
    colorSpace: 'bt709',
    ...(o.draft ? { scale: 0.5, hardwareAcceleration: 'if-possible' as const, videoBitrate: '6M' } : { crf: 18, x264Preset: 'medium' as const }),
    ...browserOpts,
    logLevel: 'error',
    onBrowserLog: (log) => {
      const m = /NODECOUNT (\d+)/.exec(log.text);
      if (m) nodeCount = Math.max(nodeCount, Number(m[1]));
    },
  });
  return (Date.now() - t) / 1000;
}

const rows: { label: string; seconds: number; fps: number; finalMin: number }[] = [];
const record = (label: string, seconds: number, n: number): void => {
  const fps = n / seconds;
  rows.push({ label, seconds, fps, finalMin: FINAL_FRAMES / fps / 60 });
  console.log(`${label.padEnd(44)} ${seconds.toFixed(1).padStart(6)} s  ${fps.toFixed(1).padStart(6)} fps  -> 5400 frames ~ ${(FINAL_FRAMES / fps / 60).toFixed(1)} min (naive)`);
};

// ---- matrix: concurrency x image format, landscape, density 1
const formats: { name: string; imageFormat: 'jpeg' | 'png'; jpegQuality?: number }[] = [
  { name: 'jpeg95', imageFormat: 'jpeg', jpegQuality: 95 },
  { name: 'jpeg80', imageFormat: 'jpeg', jpegQuality: 80 },
  { name: 'png', imageFormat: 'png' },
];
let best: { concurrency: number; format: (typeof formats)[number]; seconds: number } | null = null;
for (const f of formats) {
  for (const concurrency of concurrencies) {
    const seconds = await timed({ id: 'HeavyLandscape', density: 1, concurrency, imageFormat: f.imageFormat, ...(f.jpegQuality ? { jpegQuality: f.jpegQuality } : {}), frames });
    record(`landscape d=1 ${f.name} c=${concurrency}`, seconds, frames);
    if (!best || (f.name !== 'png' && seconds < best.seconds)) {
      if (f.name !== 'png') best = { concurrency, format: f, seconds };
    }
  }
}
if (!best) throw new Error('no best configuration');
console.log(`\nbest final-quality config: ${best.format.name} at concurrency ${best.concurrency}`);

// ---- two-point fit at the best config: separates start-up from per-frame cost
const half = Math.round(frames / 2);
const tHalf = await timed({ id: 'HeavyLandscape', density: 1, concurrency: best.concurrency, imageFormat: best.format.imageFormat, ...(best.format.jpegQuality ? { jpegQuality: best.format.jpegQuality } : {}), frames: half });
const tFull = await timed({ id: 'HeavyLandscape', density: 1, concurrency: best.concurrency, imageFormat: best.format.imageFormat, ...(best.format.jpegQuality ? { jpegQuality: best.format.jpegQuality } : {}), frames });
const perFrame = (tFull - tHalf) / (frames - half);
const startup = Math.max(0, tHalf - half * perFrame);
const finalMinFit = (startup + FINAL_FRAMES * perFrame) / 60;
console.log(`two-point fit: startup ${startup.toFixed(1)} s, ${(perFrame * 1000).toFixed(1)} ms/frame (${(1 / perFrame).toFixed(1)} fps) -> 5400 frames ~ ${finalMinFit.toFixed(1)} min`);

// ---- portrait, stress density and draft mode at the best config
const portrait = await timed({ id: 'HeavyPortrait', density: 1, concurrency: best.concurrency, imageFormat: best.format.imageFormat, ...(best.format.jpegQuality ? { jpegQuality: best.format.jpegQuality } : {}), frames });
record(`portrait d=1 ${best.format.name} c=${best.concurrency}`, portrait, frames);
const stress = await timed({ id: 'HeavyLandscape', density: 3, concurrency: best.concurrency, imageFormat: best.format.imageFormat, ...(best.format.jpegQuality ? { jpegQuality: best.format.jpegQuality } : {}), frames });
record(`landscape d=3 (stress) ${best.format.name} c=${best.concurrency}`, stress, frames);
const draftHalf = await timed({ id: 'HeavyLandscape', density: 1, concurrency: best.concurrency, imageFormat: 'jpeg', jpegQuality: 80, frames: half, draft: true });
const draftFull = await timed({ id: 'HeavyLandscape', density: 1, concurrency: best.concurrency, imageFormat: 'jpeg', jpegQuality: 80, frames, draft: true });
const draftPerFrame = (draftFull - draftHalf) / (frames - half);
const draftStartup = Math.max(0, draftHalf - half * draftPerFrame);
const draftMin = (draftStartup + FINAL_FRAMES * draftPerFrame) / 60;
record(`draft (scale 0.5, VideoToolbox) jpeg80 c=${best.concurrency}`, draftFull, frames);
console.log(`draft two-point fit: startup ${draftStartup.toFixed(1)} s, ${(draftPerFrame * 1000).toFixed(1)} ms/frame -> 5400 frames ~ ${draftMin.toFixed(1)} min`);
console.log(`DOM node count measured in the heavy scene (density 3 run included): ${nodeCount} (density-1 estimate printed by the first frame)`);

const checks = [
  { name: 'extrapolated 5400-frame FINAL <= 12 min at best concurrency', ok: finalMinFit <= 12, got: `${finalMinFit.toFixed(1)} min` },
  { name: 'extrapolated 5400-frame DRAFT <= 5 min', ok: draftMin <= 5, got: `${draftMin.toFixed(1)} min` },
];
writeFileSync(
  path.join(outDir, useShell ? 'sp2-result-shell.json' : 'sp2-result.json'),
  JSON.stringify({ cpus: cpus().length, model: cpus()[0]?.model, rows, best, startup, perFrameMs: perFrame * 1000, finalMinFit, draftMin, draftPerFrameMs: draftPerFrame * 1000, nodeCount, checks }, null, 2),
);
console.log('\nSP2 results');
for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}  -> ${c.got}`);
const pass = checks.every((c) => c.ok);
console.log(pass ? '\nSP2: PASS' : '\nSP2: FAIL (apply the bake-layers / cut-nodes fallback; see docs/SPIKES.md)');
process.exitCode = pass ? 0 : 1;
