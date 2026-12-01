// SP1 follow-up: which Remotion render options give limited-range BT.709 yuv420p (web-standard) output?
// Remotion's default JPEG frame capture produced yuvj420p / full range / bt470bg in run.ts.
//   node packages/renderer/spikes/sp1/color.ts   (run outside the sandbox: local port + Chrome)
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundle } from '@remotion/bundler';
import { renderMedia, selectComposition } from '@remotion/renderer';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..', '..', '..');
const outDir = path.join(root, '.ideareel', 'spikes', 'remotion', 'color');
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
mkdirSync(outDir, { recursive: true });

const serveUrl = await bundle({ entryPoint: path.join(here, 'index.ts'), outDir: path.join(root, '.ideareel', 'cache', 'bundle', 'sp1') });
const inputProps = { format: 'landscape' as const, useFallbackFont: false };
const composition = await selectComposition({ serveUrl, id: 'Landscape', inputProps, browserExecutable: chrome, chromeMode: 'chrome-for-testing', logLevel: 'error' });

type Combo = { name: string; imageFormat: 'jpeg' | 'png'; colorSpace?: 'default' | 'bt601' | 'bt709'; pixelFormat?: 'yuv420p' };
const combos: Combo[] = [
  { name: 'jpeg default', imageFormat: 'jpeg' },
  { name: 'jpeg + colorSpace bt709', imageFormat: 'jpeg', colorSpace: 'bt709' },
  { name: 'png default', imageFormat: 'png' },
  { name: 'png + colorSpace bt709', imageFormat: 'png', colorSpace: 'bt709' },
  { name: 'jpeg + bt709 + pixelFormat yuv420p', imageFormat: 'jpeg', colorSpace: 'bt709', pixelFormat: 'yuv420p' },
];

console.log('combo | pix_fmt | color_range | color_space | color_transfer | color_primaries | render s');
for (const c of combos) {
  const file = path.join(outDir, `${c.name.replace(/[^a-z0-9]+/gi, '_')}.mp4`);
  const t = Date.now();
  try {
    await renderMedia({
      composition,
      serveUrl,
      codec: 'h264',
      outputLocation: file,
      inputProps,
      muted: true,
      concurrency: 2,
      frameRange: [0, 29],
      imageFormat: c.imageFormat,
      ...(c.colorSpace ? { colorSpace: c.colorSpace } : {}),
      ...(c.pixelFormat ? { pixelFormat: c.pixelFormat } : {}),
      browserExecutable: chrome,
      chromeMode: 'chrome-for-testing',
      logLevel: 'error',
    });
    const p = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=pix_fmt,color_range,color_space,color_transfer,color_primaries', '-of', 'csv=p=0', file], { encoding: 'utf8' });
    console.log(`${c.name} | ${p.stdout.trim().replace(/,/g, ' | ')} | ${((Date.now() - t) / 1000).toFixed(1)}`);
  } catch (e) {
    console.log(`${c.name} | FAILED: ${String((e as Error).message).slice(0, 200)}`);
  }
}
