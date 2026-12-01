import { chmodSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { SR, splitDisplayWords } from '@ideareel/contracts';
import { SayTts, peakDb, synthesizeLine, synthesizeLineDetailed } from '../src/index.ts';
import { CountingEngine, FFMPEG_AVAILABLE, narratorVoice, tempDirs } from './helpers.ts';

const dirs = tempDirs();
afterAll(() => dirs.cleanup());
const voice = narratorVoice();

// ---------------------------------------------------------------- the say engine against a stand-in `say` (no speech synthesis needed)
// The real `say` is blocked inside some sandboxes (it silently writes an empty file), so the engine's own logic (argv, stdin,
// decoding, speech-interval timing, error reporting) is tested against a script that behaves like `say -o FILE -f -`.

function fakeSay(dir: string, source: string): { script: string; args: string; stdin: string } {
  const script = path.join(dir, 'say');
  const args = path.join(dir, 'args.txt');
  const stdin = path.join(dir, 'stdin.txt');
  writeFileSync(
    script,
    `#!/bin/sh
echo "$@" > "${args}"
out=""
while [ $# -gt 0 ]; do
  case "$1" in -o) out="$2"; shift ;; esac
  shift
done
cat > "${stdin}"
exec ffmpeg -hide_banner -loglevel error -y -f lavfi -i "${source}" -f aiff "$out"
`,
  );
  chmodSync(script, 0o755);
  return { script, args, stdin };
}

describe.skipIf(!FFMPEG_AVAILABLE || os.platform() !== 'darwin')('SayTts with a stand-in say binary', () => {
  it('passes voice and rate, feeds the spoken text through stdin, and times words over the speech interval', async () => {
    const dir = dirs.make();
    // 1.5 s tone delayed by 0.5 s, then 0.5 s of silence: speech occupies 0.5 s .. 2.0 s of a 2.5 s file
    const fake = fakeSay(dir, 'sine=f=300:r=22050:d=1.5,adelay=500:all=1,apad=pad_dur=0.5');
    const engine = new SayTts({ tools: { say: fake.script }, scratchDir: dir });
    const text = 'Use the API now, please';
    const result = await engine.synthesize({ text, spoken: 'Use the A P I now, please', voice, seed: 's' });

    expect(readFileSync(fake.args, 'utf8').trim()).toMatch(/^-v Samantha -r 175 -o \S+line\.aiff -f -$/);
    expect(readFileSync(fake.stdin, 'utf8')).toBe('Use the A P I now, please');

    expect(result.timing).toBe('proportional');
    expect(Math.abs(result.pcm.length - 2.5 * SR)).toBeLessThan(0.05 * SR); // decoded and resampled to 48 kHz mono
    expect(result.words).toHaveLength(splitDisplayWords(text).length);
    const first = result.words[0] as { t0: number };
    const last = result.words[result.words.length - 1] as { t1: number };
    expect(Math.abs(first.t0 - 0.5 * SR)).toBeLessThan(0.02 * SR); // starts where the speech starts, not at sample 0
    expect(Math.abs(last.t1 - 2.0 * SR)).toBeLessThan(0.02 * SR); // ends where it ends, before the trailing silence
    let previous = 0;
    for (const w of result.words) {
      expect(w.est).toBe(true);
      expect(w.t0).toBeGreaterThanOrEqual(previous);
      expect(w.t1).toBeGreaterThan(w.t0);
      previous = w.t1;
    }
  });

  it('feeds text that starts with a dash safely (stdin, not argv)', async () => {
    const dir = dirs.make();
    const fake = fakeSay(dir, 'sine=f=300:r=22050:d=1');
    await new SayTts({ tools: { say: fake.script }, scratchDir: dir }).synthesize({ text: '-- dash first', spoken: '-- dash first', voice, seed: 's' });
    expect(readFileSync(fake.stdin, 'utf8')).toBe('-- dash first');
    expect(readFileSync(fake.args, 'utf8')).not.toContain('dash first');
  });

  it('works through synthesizeLine: trimmed facts, then a cache hit that never runs say again', async () => {
    const dir = dirs.make();
    const fake = fakeSay(dir, 'sine=f=300:r=22050:d=1.2,adelay=300:all=1,apad=pad_dur=0.4');
    const engine = new CountingEngine(new SayTts({ tools: { say: fake.script }, scratchDir: dir }));
    const cacheDir = path.join(dir, 'cache');
    const first = await synthesizeLineDetailed({ engine, text: 'Hello there, world', voice, seed: 's', cacheDir });
    expect(first.facts.timing).toBe('proportional');
    expect(first.facts.samples).toBeLessThan(1.8 * SR); // 0.3 s lead and 0.4 s tail trimmed down to 10 ms each
    expect(first.facts.samples).toBeGreaterThan(1.2 * SR);
    expect((await synthesizeLineDetailed({ engine, text: 'Hello there, world', voice, seed: 's', cacheDir })).cacheHit).toBe(true);
    expect(engine.calls).toBe(1);
  });

  it('removes its scratch files, also when say fails', async () => {
    const dir = dirs.make();
    const ok = fakeSay(dir, 'sine=f=300:r=22050:d=1');
    await new SayTts({ tools: { say: ok.script }, scratchDir: dir }).synthesize({ text: 'hi', spoken: 'hi', voice, seed: 's' });
    expect(readdirSync(dir).filter((n) => n.startsWith('ideareel-say-'))).toEqual([]);

    const failing = path.join(dir, 'failing-say');
    writeFileSync(failing, '#!/bin/sh\necho "voice not found" >&2\nexit 1\n');
    chmodSync(failing, 0o755);
    await expect(new SayTts({ tools: { say: failing }, scratchDir: dir }).synthesize({ text: 'hi', spoken: 'hi', voice, seed: 's' })).rejects.toThrow(/say exited with code 1[\s\S]*voice not found/);
    expect(readdirSync(dir).filter((n) => n.startsWith('ideareel-say-'))).toEqual([]);
  });

  it('explains empty output (what `say` writes when speech synthesis is blocked, e.g. in a sandbox)', async () => {
    const dir = dirs.make();
    const silent = fakeSay(dir, 'anullsrc=r=22050:cl=mono:d=1');
    await expect(new SayTts({ tools: { say: silent.script }, scratchDir: dir }).synthesize({ text: 'hi', spoken: 'hi', voice, seed: 's' })).rejects.toThrow(
      /produced no audio[\s\S]*outside it/,
    );
  });

  it('refuses a voice without a say preset and reports a missing binary', async () => {
    const dir = dirs.make();
    const noSay = { ...voice, say: undefined };
    await expect(new SayTts({ scratchDir: dir }).synthesize({ text: 'hi', spoken: 'hi', voice: noSay, seed: 's' })).rejects.toThrow(/no "say" preset/);
    await expect(new SayTts({ tools: { say: '/nonexistent/say' }, scratchDir: dir }).synthesize({ text: 'hi', spoken: 'hi', voice, seed: 's' })).rejects.toThrow(/not found/);
  });

  it('has a fingerprint tied to the OS release (voices change with macOS)', () => {
    expect(new SayTts().fingerprint()).toBe(new SayTts().fingerprint());
    expect(new SayTts().fingerprint()).toContain(os.release());
  });
});

// ---------------------------------------------------------------- the real macOS say, opt-in
// IDEAREEL_TEST_SAY=1 pnpm vitest run --project unit packages/audio/test/say.test.ts   (run it OUTSIDE the Claude Code sandbox:
// inside it `say` exits 0 but writes no audio). Structural assertions only: speech varies by macOS release.

describe.skipIf(process.env.IDEAREEL_TEST_SAY !== '1')('SayTts with the real macOS say (IDEAREEL_TEST_SAY=1)', () => {
  const cacheDir = dirs.make();
  const lines = ['The bill goes to the House.', 'Then it moves to the Senate for a vote.', 'The president signs it into law.'];

  it('speaks a line: plausible duration, monotone proportional word times, est flags', async () => {
    const engine = new SayTts();
    const text = 'The bill goes to the House, then the Senate.';
    const result = await engine.synthesize({ text, spoken: text, voice, seed: 's' });
    const seconds = result.pcm.length / SR;
    expect(seconds).toBeGreaterThan(1.5);
    expect(seconds).toBeLessThan(12);
    expect(peakDb(result.pcm)).toBeGreaterThan(-40);
    expect(result.timing).toBe('proportional');
    expect(result.words).toHaveLength(splitDisplayWords(text).length);
    let previous = 0;
    for (const w of result.words) {
      expect(w.est).toBe(true);
      expect(w.t0).toBeGreaterThanOrEqual(previous);
      expect(w.t1).toBeGreaterThan(w.t0);
      expect(w.t1).toBeLessThanOrEqual(result.pcm.length);
      previous = w.t1;
    }
  }, 60_000);

  it('caches: a rerun is a hit with no engine call, and editing one line re-synthesizes exactly that line', async () => {
    const engine = new CountingEngine(new SayTts());
    const run = (texts: string[]): Promise<unknown[]> => Promise.all(texts.map((text, i) => synthesizeLine({ engine, text, voice, seed: `l${i}`, cacheDir })));
    await run(lines);
    expect(engine.calls).toBe(3);
    await run(lines);
    expect(engine.calls).toBe(3);
    await run([lines[0] as string, 'Then it goes to the Senate for debate.', lines[2] as string]);
    expect(engine.calls).toBe(4);
    const facts = await synthesizeLine({ engine, text: lines[0] as string, voice, seed: 'l0', cacheDir });
    expect(existsSync(facts.pcm)).toBe(true);
    expect(facts.samples / SR).toBeGreaterThan(1);
  }, 120_000);
});
