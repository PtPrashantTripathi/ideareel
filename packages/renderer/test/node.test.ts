import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { staticLayoutIssues } from '../src/engine/audit.ts';
import { settledFrame } from '../src/engine/settled.ts';
import { assertBrowserAvailable, browserChoice, headlessShellDir, isHeadlessShellInstalled } from '../src/node/browser.ts';
import { bundleSourceHash } from '../src/node/bundle.ts';
import { makeContactSheet } from '../src/node/check.ts';
import { sampleTimeline } from '../src/sample.ts';

function fakeRepo(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'ideareel-renderer-'));
  mkdirSync(path.join(root, 'packages', 'renderer', 'src'), { recursive: true });
  mkdirSync(path.join(root, 'packages', 'contracts', 'src'), { recursive: true });
  mkdirSync(path.join(root, 'packages', 'catalog', 'generated'), { recursive: true });
  writeFileSync(path.join(root, 'packages', 'renderer', 'src', 'a.tsx'), 'export const a = 1;');
  writeFileSync(path.join(root, 'packages', 'contracts', 'src', 'b.ts'), 'export const b = 1;');
  writeFileSync(path.join(root, 'packages', 'catalog', 'generated', 'browser.ts'), 'export const C = 1;');
  return root;
}

describe('bundleSourceHash', () => {
  it('is stable, and changes when any bundled source or the generated catalog data changes', () => {
    const root = fakeRepo();
    const h1 = bundleSourceHash(root);
    expect(bundleSourceHash(root)).toBe(h1);
    writeFileSync(path.join(root, 'packages', 'renderer', 'src', 'a.tsx'), 'export const a = 2;');
    const h2 = bundleSourceHash(root);
    expect(h2).not.toBe(h1);
    writeFileSync(path.join(root, 'packages', 'catalog', 'generated', 'browser.ts'), 'export const C = 2;');
    expect(bundleSourceHash(root)).not.toBe(h2);
  });

  it('ignores src/node (the worker never enters the browser bundle)', () => {
    const root = fakeRepo();
    const before = bundleSourceHash(root);
    mkdirSync(path.join(root, 'packages', 'renderer', 'src', 'node'));
    writeFileSync(path.join(root, 'packages', 'renderer', 'src', 'node', 'render.ts'), 'export const x = 1;');
    expect(bundleSourceHash(root)).toBe(before);
  });
});

describe('browser choice', () => {
  it('defaults to the pinned headless shell and uses an installed Chrome only when named', () => {
    expect(browserChoice(null)).toEqual({ chromeMode: 'headless-shell' });
    expect(browserChoice(undefined)).toEqual({ chromeMode: 'headless-shell' });
    expect(browserChoice('/Applications/Chrome')).toEqual({ chromeMode: 'chrome-for-testing', browserExecutable: '/Applications/Chrome' });
  });

  it('refuses to start a surprise download: a missing shell is an error that points at `setup browser`', () => {
    const root = fakeRepo();
    expect(isHeadlessShellInstalled(root)).toBe(false);
    expect(() => assertBrowserAvailable(root, { chromeMode: 'headless-shell' })).toThrow(/setup browser/);
    mkdirSync(headlessShellDir(root), { recursive: true });
    expect(isHeadlessShellInstalled(root)).toBe(true);
    expect(() => assertBrowserAvailable(root, { chromeMode: 'headless-shell' })).not.toThrow();
  });

  it('checks a custom executable exists', () => {
    expect(() => assertBrowserAvailable('/', { chromeMode: 'chrome-for-testing', browserExecutable: '/no/such/chrome' })).toThrow(/does not exist/);
  });
});

describe('settledFrame', () => {
  const t = sampleTimeline();
  it('lands after the last beat settles, but never inside a transition window', () => {
    // s1.1: the line ends at 60, later than the last beat (34) + 24 = 58; a 10-frame fade overlaps the shot's last frames (usable to 89)
    expect(settledFrame(t, 0, 0)).toBe(60);
    // s2.1: last beat at 206 + 24 = 230, later than the line end (226); it is the last scene, so the whole shot is usable up to 239
    expect(settledFrame(t, 1, 0)).toBe(230);
  });

  it('is clamped to the usable end of a shot that is followed by a transition', () => {
    const c = structuredClone(t);
    c.scenes[0]!.shots[0]!.beats = [{ frame: 95, act: 'reveal', target: 'subtitle', src: 'word' }];
    expect(settledFrame(c, 0, 0)).toBe(89); // 100 - 10 (fade) - 1
  });

  it('is clamped to after the incoming transition for the first shot of a scene', () => {
    // defensive: the compiler never puts narration inside a transition, but the settled frame must not land in one anyway
    const c = structuredClone(t);
    c.scenes[1]!.transitionIn = { id: 'tr.fade', frames: 40 };
    const shot = c.scenes[1]!.shots[0]!;
    shot.beats = [];
    shot.contentFrom = 92;
    shot.contentTo = 100; // wanted = max(92 + 24, 100) = 116, inside the 40-frame fade that runs 90..130
    expect(settledFrame(c, 1, 0)).toBe(130); // shot.from + 40
  });

  it('throws on a shot that does not exist', () => {
    expect(() => settledFrame(t, 5, 0)).toThrow(/no shot/);
  });
});

describe('staticLayoutIssues', () => {
  it('is clean for the sample timeline', () => {
    expect(staticLayoutIssues(sampleTimeline())).toEqual([]);
  });

  it('flags beats on targets the template does not have, beats outside their shot, and empty slots', () => {
    const t = sampleTimeline();
    const shot = t.scenes[1]!.shots[0]!;
    shot.beats.push({ frame: 150, act: 'reveal', target: 'item9', src: 'word' });
    shot.beats.push({ frame: 999, act: 'sfx', ref: 'sfx.pop', src: 'spread' });
    shot.text.item1 = '  ';
    const codes = staticLayoutIssues(t).map((i) => i.code);
    expect(codes).toContain('unknown_target');
    expect(codes).toContain('out_of_safe');
    expect(codes).toContain('overflow');
  });
});

describe('contact sheet', () => {
  const ffmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
  it.skipIf(!ffmpeg)('tiles settled stills into one PNG', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ideareel-sheet-'));
    for (let i = 1; i <= 4; i++) {
      spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `color=c=0x${i}0${i}0${i}0:s=320x180:d=1`, '-frames:v', '1', path.join(dir, `00${i}-s${i}.1.png`)]);
    }
    const out = path.join(dir, 'sheet.png');
    expect(makeContactSheet(dir, out, 'landscape')).toBe(out);
    expect(existsSync(out)).toBe(true);
  });

  it('returns null when there is nothing to tile', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ideareel-sheet-'));
    expect(makeContactSheet(dir, path.join(dir, 'x.png'), 'portrait')).toBeNull();
    expect(makeContactSheet(path.join(dir, 'missing'), path.join(dir, 'x.png'), 'portrait')).toBeNull();
  });
});
