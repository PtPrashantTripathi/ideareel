// SP2 follow-up: per-frame cost was ~68 ms and independent of scene complexity, image format and (above 2 tabs) concurrency,
// which points at a fixed cost in Chrome's capture path. Sweep Chrome's GL backend and low concurrency to look for headroom.
//   node packages/renderer/spikes/sp2/gl.ts [--frames 150]   (outside the sandbox)
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundle } from '@remotion/bundler';
import { renderMedia, selectComposition } from '@remotion/renderer';

const args = process.argv.slice(2);
const frames = Number(args[args.indexOf('--frames') + 1] || '150');
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..', '..', '..');
const outDir = path.join(root, '.ideareel', 'spikes', 'remotion');
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
mkdirSync(outDir, { recursive: true });

const serveUrl = await bundle({ entryPoint: path.join(here, 'index.ts'), outDir: path.join(root, '.ideareel', 'cache', 'bundle', 'sp2') });
const inputProps = { density: 1 };

type Gl = 'angle' | 'swangle' | 'swiftshader' | 'angle-egl' | null;
const gls: Gl[] = [null, 'angle', 'swangle', 'swiftshader'];
const concurrencies = [1, 2, 3, 4];

console.log(`gl backend x concurrency, ${frames} frames, landscape heavy scene, jpeg80`);
for (const gl of gls) {
  for (const concurrency of concurrencies) {
    try {
      const composition = await selectComposition({ serveUrl, id: 'HeavyLandscape', inputProps, browserExecutable: chrome, chromeMode: 'chrome-for-testing', chromiumOptions: { gl }, logLevel: 'error' });
      const t = Date.now();
      await renderMedia({
        composition, serveUrl, codec: 'h264', outputLocation: path.join(outDir, 'sp2-gl.mp4'), inputProps, muted: true,
        frameRange: [0, frames - 1], concurrency, imageFormat: 'jpeg', jpegQuality: 80, colorSpace: 'bt709', crf: 18,
        browserExecutable: chrome, chromeMode: 'chrome-for-testing', chromiumOptions: { gl }, logLevel: 'error',
      });
      const s = (Date.now() - t) / 1000;
      console.log(`gl=${String(gl).padEnd(11)} c=${concurrency}  ${s.toFixed(1).padStart(5)} s  ${(frames / s).toFixed(1).padStart(5)} fps  -> 5400 frames ~ ${((5400 / (frames / s)) / 60).toFixed(1)} min`);
    } catch (e) {
      console.log(`gl=${String(gl).padEnd(11)} c=${concurrency}  FAILED ${String((e as Error).message).slice(0, 120)}`);
    }
  }
}
