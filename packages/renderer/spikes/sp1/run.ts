// SP1 - does Remotion 4.0.547 work on this machine (Node 26.12, pnpm workspace, Chrome, fontsource fonts)?
//
//   node packages/renderer/spikes/sp1/run.ts [--chrome <path>] [--mode chrome-for-testing,headless-shell] [--studio]
//
// Pass criteria (docs/SPIKES.md): two MP4s (1920x1080 and 1080x1920, 60 frames, h264), the imported font demonstrably
// used, Studio answers on localhost, no engine or native-module errors.
// Rendering serves the bundle over HTTP on a local port, so this must run OUTSIDE the Claude Code sandbox (port binding).
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundle } from '@remotion/bundler';
import { renderMedia, renderStill, selectComposition } from '@remotion/renderer';

type ChromeMode = 'headless-shell' | 'chrome-for-testing';

const args = process.argv.slice(2);
const opt = (name: string, fallback: string): string => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? (args[i + 1] as string) : fallback;
};
const here = path.dirname(fileURLToPath(import.meta.url));
const rendererDir = path.resolve(here, '..', '..');
const root = path.resolve(rendererDir, '..', '..');
const outDir = path.join(root, '.ideareel', 'spikes', 'remotion');
const bundleDir = path.join(root, '.ideareel', 'cache', 'bundle', 'sp1');
const chrome = opt('chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
// --browser shell: Remotion's pinned Chrome Headless Shell (default renderer browser, ~9x faster per SP2); chrome: the installed Google Chrome.
const useShell = opt('browser', 'shell') === 'shell';
const modes = opt('mode', useShell ? 'headless-shell' : 'chrome-for-testing,headless-shell').split(',') as ChromeMode[];
const browserFor = (mode: ChromeMode) => (useShell ? ({ chromeMode: mode } as const) : ({ browserExecutable: chrome, chromeMode: mode } as const));
const withStudio = args.includes('--studio');
mkdirSync(outDir, { recursive: true });
mkdirSync(bundleDir, { recursive: true });

const results: Record<string, unknown> = { node: process.version, browser: useShell ? 'headless-shell' : chrome, startedModes: modes };
const checks: { name: string; ok: boolean; got: string }[] = [];
const check = (name: string, ok: boolean, got: string): void => {
  checks.push({ name, ok, got });
};

interface ProbeStream {
  codec_name?: string;
  width?: number;
  height?: number;
  pix_fmt?: string;
  nb_read_frames?: string;
}
function ffprobeVideo(file: string): ProbeStream {
  const r = spawnSync(
    'ffprobe',
    ['-v', 'error', '-select_streams', 'v:0', '-count_frames', '-show_entries', 'stream=codec_name,width,height,pix_fmt,nb_read_frames', '-of', 'json', file],
    { encoding: 'utf8' },
  );
  return (JSON.parse(r.stdout || '{}') as { streams?: ProbeStream[] }).streams?.[0] ?? {};
}
function audioStreams(file: string): number {
  const r = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', file], { encoding: 'utf8' });
  return r.stdout.trim() === '' ? 0 : r.stdout.trim().split('\n').length;
}

// ---------------------------------------------------------------- bundle once, render both formats

console.log(`SP1: node ${process.version}, browser ${useShell ? 'Remotion Chrome Headless Shell (pinned)' : chrome}`);
let t = Date.now();
const serveUrl = await bundle({ entryPoint: path.join(here, 'index.ts'), outDir: bundleDir });
console.log(`bundled in ${((Date.now() - t) / 1000).toFixed(1)} s -> ${path.relative(root, serveUrl)}`);
results.bundleSeconds = (Date.now() - t) / 1000;

let usedMode: ChromeMode | null = null;
const errors: Record<string, string> = {};
const renderTimes: Record<string, number> = {};
for (const mode of modes) {
  try {
    for (const [id, format] of [['Landscape', 'landscape'], ['Portrait', 'portrait']] as const) {
      const inputProps = { format, useFallbackFont: false };
      const composition = await selectComposition({ serveUrl, id, inputProps, ...browserFor(mode), logLevel: 'warn' });
      t = Date.now();
      await renderMedia({
        composition,
        serveUrl,
        codec: 'h264',
        outputLocation: path.join(outDir, `${format}.mp4`),
        inputProps,
        muted: true,
        concurrency: 2,
        // Without this, JPEG capture yields yuvj420p / full range / bt470bg. bt709 gives web-standard yuv420p, tv range.
        colorSpace: 'bt709',
        ...browserFor(mode),
        logLevel: 'warn',
      });
      renderTimes[`${mode}:${id}`] = (Date.now() - t) / 1000;
      console.log(`[${mode}] rendered ${id} (60 frames) in ${renderTimes[`${mode}:${id}`]?.toFixed(1)} s`);
    }
    usedMode = mode;
    break;
  } catch (e) {
    errors[mode] = String((e as Error).message ?? e).slice(0, 600);
    console.log(`[${mode}] FAILED: ${errors[mode]}`);
  }
}
results.usedMode = usedMode;
results.modeErrors = errors;
results.renderSeconds = renderTimes;
check('a Chrome mode rendered both formats', usedMode !== null, String(usedMode));

if (usedMode) {
  // font proof: same frame with Fredoka vs a generic fallback must differ
  const stills = { fredoka: path.join(outDir, 'still-fredoka.png'), fallback: path.join(outDir, 'still-fallback.png') };
  for (const [name, useFallbackFont] of [['fredoka', false], ['fallback', true]] as const) {
    const inputProps = { format: 'landscape' as const, useFallbackFont };
    const composition = await selectComposition({ serveUrl, id: 'Landscape', inputProps, ...browserFor(usedMode), logLevel: 'warn' });
    await renderStill({ composition, serveUrl, output: stills[name], frame: 30, inputProps, ...browserFor(usedMode), logLevel: 'warn' });
  }
  const psnr = spawnSync('ffmpeg', ['-hide_banner', '-i', stills.fredoka, '-i', stills.fallback, '-lavfi', 'psnr', '-f', 'null', '-'], { encoding: 'utf8' });
  const avg = /average:(\S+)/.exec(psnr.stderr)?.[1] ?? 'unknown';
  results.fontPsnrAverage = avg;
  check('imported font is demonstrably used (Fredoka vs fallback stills differ)', avg !== 'inf' && avg !== 'unknown', `PSNR average ${avg} dB`);

  // container / stream facts for both formats
  for (const [format, w, h] of [['landscape', 1920, 1080], ['portrait', 1080, 1920]] as const) {
    const file = path.join(outDir, `${format}.mp4`);
    const v = ffprobeVideo(file);
    results[`probe_${format}`] = v;
    check(`${format}.mp4 is ${w}x${h}`, v.width === w && v.height === h, `${v.width}x${v.height}`);
    check(`${format}.mp4 is h264 yuv420p with 60 frames`, v.codec_name === 'h264' && v.pix_fmt === 'yuv420p' && v.nb_read_frames === '60', `${v.codec_name} ${v.pix_fmt} ${v.nb_read_frames} frames`);
    check(`${format}.mp4 has no audio track (renders are muted)`, audioStreams(file) === 0, `${audioStreams(file)} audio streams`);
  }

  // ffmpeg mux of the muted render with an audio track (the real pipeline muxes the mastered WAV)
  const muxed = path.join(outDir, 'muxed.mp4');
  const mux = spawnSync(
    'ffmpeg',
    ['-hide_banner', '-nostats', '-y', '-i', path.join(outDir, 'landscape.mp4'), '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2:sample_rate=48000', '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2', '-shortest', '-movflags', '+faststart', muxed],
    { encoding: 'utf8' },
  );
  check('ffmpeg mux of the muted render succeeds (video copied)', mux.status === 0 && audioStreams(muxed) === 1, `status ${mux.status}, ${audioStreams(muxed)} audio stream`);
}

// ---------------------------------------------------------------- Studio answers on localhost

if (withStudio) {
  const port = 3399;
  const studio: ChildProcess = spawn('pnpm', ['exec', 'remotion', 'studio', 'spikes/sp1/index.ts', `--port=${port}`, '--no-open'], {
    cwd: rendererDir,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  studio.stdout?.on('data', (d: Buffer) => (log += d.toString()));
  studio.stderr?.on('data', (d: Buffer) => (log += d.toString()));
  let status = 0;
  let title = '';
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline && status !== 200) {
    await new Promise((r) => setTimeout(r, 1500));
    try {
      const res = await fetch(`http://localhost:${port}/`);
      status = res.status;
      title = /<title>([^<]*)<\/title>/.exec(await res.text())?.[1] ?? '';
    } catch {
      /* not up yet */
    }
  }
  if (studio.pid) process.kill(-studio.pid, 'SIGTERM');
  results.studio = { status, title, logTail: log.slice(-400) };
  check('Remotion Studio answers on localhost', status === 200, `HTTP ${status} "${title}"`);
}

// ---------------------------------------------------------------- verdict

results.checks = checks;
writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(results, null, 2));
console.log('\nSP1 results');
for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}  -> ${c.got}`);
const pass = checks.length > 0 && checks.every((c) => c.ok);
console.log(`\nresult written to ${path.relative(root, path.join(outDir, 'result.json'))}`);
console.log(pass ? '\nSP1: PASS' : '\nSP1: FAIL (see docs/SPIKES.md for the fallback)');
process.exitCode = pass ? 0 : 1;
