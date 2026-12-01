import { chmodSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GOLDEN, GOLDEN_RAW, bodyJson, createHarness, errorCodeOf, makeProject, removeTempDirs, request, startRun, tempDir, touch, writeFiles, type Harness } from './helpers.ts';

// Editing narration lines: the only write the page can cause. The edit must change exactly the named line, keep every other byte, be
// refused when it would break what `voice` and `compile` need (anchor markers), and never leave a half-written file behind.

const SLUG = '20261130-edit';
let h: Harness;
let dir: string;
let file: string;

beforeEach(() => {
  h = createHarness();
  dir = makeProject(h.root, SLUG);
  file = path.join(dir, 'storyboard.json');
});
afterEach(() => {
  h.app.dispose();
  removeTempDirs();
});

const edit = (edits: unknown, slug = SLUG) => h.put(`/api/projects/${slug}/lines`, { edits });
const text = (id: string): string => {
  const sb = JSON.parse(readFileSync(file, 'utf8')) as { scenes: { shots: { lines: { id: string; text: string }[] }[] }[] };
  const line = sb.scenes.flatMap((s) => s.shots.flatMap((sh) => sh.lines)).find((l) => l.id === id);
  if (line === undefined) throw new Error(`no line ${id}`);
  return line.text;
};
const unchanged = (): boolean => readFileSync(file, 'utf8') === GOLDEN;

it('the golden fixture is in the format the CLI writes, so the byte comparisons below are meaningful', () => {
  expect(GOLDEN).toBe(GOLDEN_RAW);
});

describe('PUT /api/projects/:slug/lines', () => {
  it('replaces the text of the named line and changes nothing else, byte for byte', async () => {
    const old = text('s1.1.3');
    const res = await edit([{ id: 's1.1.3', text: 'A brand new closing line.' }]);
    expect(res.status).toBe(200);
    expect(bodyJson(res)).toEqual({ changed: 1 });
    expect(readFileSync(file, 'utf8')).toBe(GOLDEN.replace(JSON.stringify(old), JSON.stringify('A brand new closing line.')));
    const before = GOLDEN.split('\n');
    const after = readFileSync(file, 'utf8').split('\n');
    expect(after).toHaveLength(before.length);
    expect(after.filter((line, i) => line !== before[i])).toHaveLength(1);
  });

  it('edits several lines of several shots in one request', async () => {
    const res = await edit([
      { id: 's2.1.3', text: 'Only members of Congress can introduce it.' },
      { id: 's4.1.3', text: 'Every step is a chance for a bill to change.' },
      { id: 's6.1.2', text: '{#a3}Now you know where to follow the next one.' },
    ]);
    expect(bodyJson(res)).toEqual({ changed: 3 });
    expect(text('s2.1.3')).toBe('Only members of Congress can introduce it.');
    expect(text('s4.1.3')).toBe('Every step is a chance for a bill to change.');
    expect(text('s6.1.2')).toBe('{#a3}Now you know where to follow the next one.');
    expect(text('s1.1.1')).toBe('Every law you live under {#a1}started as an idea.');
  });

  it('keeps non-ASCII text in the lines it does not touch exactly as it was', async () => {
    const sb = JSON.parse(GOLDEN) as { scenes: { shots: { lines: { text: string }[] }[] }[] };
    (sb.scenes[0]?.shots[0]?.lines[2] as { text: string }).text = 'Café — “quoted” text with an emoji 🎬 and an ampersand & a slash / and a backslash \\.';
    const original = `${JSON.stringify(sb, null, 2)}\n`;
    writeFileSync(file, original);
    const res = await edit([{ id: 's2.1.3', text: 'Naïve façade.' }]);
    expect(bodyJson(res)).toEqual({ changed: 1 });
    const old = 'Only members of Congress can formally introduce it, though.';
    expect(readFileSync(file, 'utf8')).toBe(original.replace(JSON.stringify(old), JSON.stringify('Naïve façade.')));
  });

  it('counts only the lines whose text really changed, and does not touch the file when none did', async () => {
    const before = statSync(file);
    const same = await edit([{ id: 's1.1.3', text: text('s1.1.3') }]);
    expect(bodyJson(same)).toEqual({ changed: 0 });
    const after = statSync(file);
    expect([after.mtimeMs, after.ino, after.size]).toEqual([before.mtimeMs, before.ino, before.size]);
    expect(unchanged()).toBe(true);

    const mixed = await edit([
      { id: 's1.1.3', text: text('s1.1.3') },
      { id: 's2.1.3', text: 'A different sentence entirely.' },
    ]);
    expect(bodyJson(mixed)).toEqual({ changed: 1 });
  });

  it('accepts an empty list of edits and writes nothing', async () => {
    const res = await edit([]);
    expect(bodyJson(res)).toEqual({ changed: 0 });
    expect(unchanged()).toBe(true);
  });

  it('trims the text and nothing more', async () => {
    await edit([{ id: 's2.1.3', text: '  Two  spaces inside stay.\n' }]);
    expect(text('s2.1.3')).toBe('Two  spaces inside stay.');
  });

  it('treats an edit equal to the current text after trimming as unchanged', async () => {
    const res = await edit([{ id: 's1.1.3', text: `  ${text('s1.1.3')}  ` }]);
    expect(bodyJson(res)).toEqual({ changed: 0 });
  });

  describe('text limits', () => {
    it('accepts 220 characters and refuses 221', async () => {
      expect(bodyJson(await edit([{ id: 's2.1.3', text: 'x'.repeat(220) }]))).toEqual({ changed: 1 });
      const long = await edit([{ id: 's2.1.2', text: 'x'.repeat(221) }]);
      expect(long.status).toBe(400);
      expect(errorCodeOf(long)).toBe('invalid_edit');
    });

    it('counts the markers toward the 220 characters, as the storyboard schema does', async () => {
      const exactly = `${'x'.repeat(214)} {#a3}x`; // 214 + space + 5 + 1 = 221
      expect(exactly.length).toBe(221);
      expect((await edit([{ id: 's1.1.3', text: exactly }])).status).toBe(400);
    });

    it.each([
      ['empty', ''],
      ['only spaces', '   '],
      ['only a line break', '\n'],
      ['a line break inside', 'two\nlines'],
      ['a carriage return inside', 'two\rlines'],
      ['a tab inside', 'a\tb'],
      ['a NUL', 'a\u0000b'],
      ['an escape character', 'a\u001bb'],
      ['a delete character', 'a\u007fb'],
      ['a C1 control character', 'a\u0085b'],
    ])('refuses text that is %s', async (_label, value) => {
      const res = await edit([{ id: 's2.1.3', text: value }]);
      expect(res.status).toBe(400);
      expect(unchanged()).toBe(true);
    });
  });

  describe('anchor markers', () => {
    it('keeps markers a1..a8 in order, in a shot where they are free', async () => {
      const res = await edit([{ id: 's1.1.3', text: 'Follow {#a3}along and you will see every step.' }]);
      expect(bodyJson(res)).toEqual({ changed: 1 });
    });

    it('lets markers move to another word of the same line', async () => {
      const res = await edit([{ id: 's1.1.1', text: 'Every law you {#a1}live under started as an idea.' }]);
      expect(bodyJson(res)).toEqual({ changed: 1 });
    });

    it.each([
      ['an unknown marker', 'Follow {#a9}along.', 'invalid anchor marker'],
      ['marker a0', 'Follow {#a0}along.', 'invalid anchor marker'],
      ['a marker in capitals', 'Follow {#A3}along.', 'invalid anchor marker'],
      ['an empty marker', 'Follow {#}along.', 'invalid anchor marker'],
      ['a start marker (reserved for beats)', 'Follow {#start}along.', 'invalid anchor marker'],
      ['an unclosed marker', 'Follow {#a3 along.', 'malformed anchor marker'],
      ['a stray closing brace', 'Follow a3} along.', 'malformed anchor marker'],
      ['a marker glued to the end of a word', 'Follow along{#a3} now.', 'must sit immediately before a word'],
      ['the same marker twice in a line', 'Follow {#a3}along {#a3}now.', 'duplicate anchor'],
      ['only markers', '{#a3} {#a4}', 'no words'],
    ])('refuses %s', async (_label, value, message) => {
      const res = await edit([{ id: 's1.1.3', text: value }]);
      expect(res.status).toBe(400);
      expect(errorCodeOf(res)).toBe('invalid_edit');
      expect(String((bodyJson(res).error as { message: string }).message)).toContain(message);
      expect(unchanged()).toBe(true);
    });

    it('refuses a marker that another line of the shot already uses', async () => {
      const res = await edit([{ id: 's1.1.3', text: 'Follow {#a1}along.' }]);
      expect(res.status).toBe(400);
      expect(String((bodyJson(res).error as { message: string }).message)).toContain('used more than once');
    });

    it('refuses markers that are out of reading order', async () => {
      // s2.1 has a1, a2 and then a3 on its fourth line; a4 on the third line would put a3 after a4
      const res = await edit([{ id: 's2.1.3', text: 'Only {#a4}members can introduce it.' }]);
      expect(res.status).toBe(400);
      expect(String((bodyJson(res).error as { message: string }).message)).toContain('reading order');
    });

    it('refuses an edit that removes the marker a beat is tied to', async () => {
      const res = await edit([{ id: 's1.1.1', text: 'Every law you live under started as an idea.' }]);
      expect(res.status).toBe(400);
      expect(String((bodyJson(res).error as { message: string }).message)).toContain('{#a1}');
      expect(unchanged()).toBe(true);
    });

    it('judges the shot as it will be after the whole request, so a marker can move between lines', async () => {
      // s5.1: a3 sits on the third line; moving it to the fourth line is fine as one request
      const moved = await edit([
        { id: 's5.1.3', text: 'Congress can still override a veto, but only with a two-thirds vote in both chambers.' },
        { id: 's5.1.4', text: 'It is the {#a3}final and most dramatic step on the journey.' },
      ]);
      expect(moved.status).toBe(200);
      expect(bodyJson(moved)).toEqual({ changed: 2 });
    });

    it('does not hold an edit hostage to problems the shot already had', async () => {
      // a storyboard that needs attention (a1 used twice) can still be repaired one line at a time
      const broken = JSON.parse(GOLDEN) as { scenes: { shots: { lines: { text: string }[] }[] }[] };
      (broken.scenes[0]?.shots[0]?.lines[2] as { text: string }).text = 'Follow {#a1}along.';
      writeFileSync(file, `${JSON.stringify(broken, null, 2)}\n`);
      const unrelated = await edit([{ id: 's1.1.2', text: 'Here is the journey that idea takes {#a2}through the Capitol.' }]);
      expect(unrelated.status).toBe(200);
      const fix = await edit([{ id: 's1.1.3', text: 'Follow along.' }]);
      expect(fix.status).toBe(200);
    });
  });

  describe('request shape', () => {
    it.each([
      ['an unknown line', [{ id: 's9.9.9', text: 'x' }]],
      ['a scene id instead of a line id', [{ id: 's1', text: 'x' }]],
      ['a shot id instead of a line id', [{ id: 's1.1', text: 'x' }]],
      ['four segments', [{ id: 's1.1.1.1', text: 'x' }]],
      ['capital letters', [{ id: 'S1.1.1', text: 'x' }]],
      ['a trailing space', [{ id: 's1.1.1 ', text: 'x' }]],
      ['a path', [{ id: '../s1.1.1', text: 'x' }]],
      ['an empty id', [{ id: '', text: 'x' }]],
      ['a numeric id', [{ id: 1, text: 'x' }]],
      ['numeric text', [{ id: 's1.1.1', text: 5 }]],
      ['missing text', [{ id: 's1.1.1' }]],
      ['an extra field on an edit', [{ id: 's1.1.1', text: 'x', speaker: 'narr' }]],
      ['an entry that is not an object', ['s1.1.1']],
      ['null', [null]],
      ['the same line twice', [{ id: 's2.1.3', text: 'a' }, { id: 's2.1.3', text: 'b' }]],
    ])('refuses %s with 400', async (_label, edits) => {
      const res = await edit(edits);
      expect(res.status).toBe(400);
      expect(errorCodeOf(res)).toBe('invalid_edit');
      expect(unchanged()).toBe(true);
    });

    it.each([
      ['edits that is not a list', { edits: 'x' }],
      ['no edits', {}],
      ['an extra top-level field', { edits: [], extra: 1 }],
      ['a bare list', []],
      ['null', null],
      ['a string', 'edits'],
    ])('refuses a body with %s', async (_label, body) => {
      const res = await h.put(`/api/projects/${SLUG}/lines`, body);
      expect(res.status).toBe(400);
    });

    it('refuses a body that is not JSON', async () => {
      const res = await h.app.handle(request('PUT', `/api/projects/${SLUG}/lines`, { body: Buffer.from('{"edits":') }));
      expect(res.status).toBe(400);
      expect(errorCodeOf(res)).toBe('invalid_json');
    });

    it('applies nothing when any edit of a batch is refused', async () => {
      const res = await edit([
        { id: 's2.1.3', text: 'This one is fine.' },
        { id: 's1.1.1', text: 'This one drops the marker a beat needs.' },
      ]);
      expect(res.status).toBe(400);
      expect(unchanged()).toBe(true);
    });
  });

  describe('which projects can be edited', () => {
    it('answers 404 for a project that does not exist and 400 for a name that is not one', async () => {
      expect((await edit([], '20261130-missing')).status).toBe(404);
      expect((await edit([], '..')).status).toBe(400);
      expect((await edit([], 'UPPER')).status).toBe(400);
    });

    it('answers 404 when the project has no storyboard yet', async () => {
      makeProject(h.root, '20261130-planning', { 'storyboard.json': null });
      const res = await edit([{ id: 's1.1.1', text: 'x' }], '20261130-planning');
      expect(res.status).toBe(404);
      expect(errorCodeOf(res)).toBe('storyboard_missing');
    });

    it('answers 409 when storyboard.json is not valid JSON, and leaves it alone', async () => {
      writeFileSync(file, '{ half a file');
      const res = await edit([{ id: 's1.1.1', text: 'x' }]);
      expect(res.status).toBe(409);
      expect(errorCodeOf(res)).toBe('storyboard_unreadable');
      expect(readFileSync(file, 'utf8')).toBe('{ half a file');
    });

    it('refuses while a run is working on the project, and allows it again afterwards', async () => {
      const { child } = await startRun(h, { command: 'voice', project: SLUG });
      const busy = await edit([{ id: 's2.1.3', text: 'Changed under a running voice.' }]);
      expect(busy.status).toBe(409);
      expect(errorCodeOf(busy)).toBe('project_busy');
      expect(unchanged()).toBe(true);
      await child.exit(0);
      expect(bodyJson(await edit([{ id: 's2.1.3', text: 'Changed afterwards.' }]))).toEqual({ changed: 1 });
    });

    it('does not follow a storyboard.json that is a symlink out of the project', async () => {
      const outside = tempDir();
      writeFiles(outside, { 'storyboard.json': GOLDEN });
      const trap = makeProject(h.root, '20261130-trap', { 'storyboard.json': null });
      symlinkSync(path.join(outside, 'storyboard.json'), path.join(trap, 'storyboard.json'));
      const res = await edit([{ id: 's1.1.3', text: 'Planted.' }], '20261130-trap');
      expect(res.status).toBe(404);
      expect(readFileSync(path.join(outside, 'storyboard.json'), 'utf8')).toBe(GOLDEN);
    });
  });

  describe('writing', () => {
    it('replaces the file by renaming a finished copy over it and leaves no temporary file behind', async () => {
      const listing = readdirSync(dir).sort();
      const inode = statSync(file).ino;
      await edit([{ id: 's2.1.3', text: 'A new third line.' }]);
      expect(statSync(file).ino).not.toBe(inode);
      expect(readdirSync(dir).sort()).toEqual(listing);
    });

    it('keeps the permission bits of the file', async () => {
      chmodSync(file, 0o640);
      await edit([{ id: 's2.1.3', text: 'A new third line.' }]);
      expect(statSync(file).mode & 0o777).toBe(0o640);
    });

    it.skipIf(process.getuid?.() === 0)('leaves the original untouched, and says so, when the new file cannot be written', async () => {
      chmodSync(dir, 0o555);
      try {
        const res = await edit([{ id: 's2.1.3', text: 'This cannot be saved.' }]);
        expect(res.status).toBe(500);
        expect(errorCodeOf(res)).toBe('write_failed');
        expect(String((bodyJson(res).error as { message: string }).message)).not.toContain(h.root);
      } finally {
        chmodSync(dir, 0o755);
      }
      expect(unchanged()).toBe(true);
      expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    });

    it('makes the voice stage stale (the CLI notices a changed storyboard by its modification time), but not on a no-op save', async () => {
      const past = 1_700_000_000;
      writeFiles(dir, { 'facts.json': '{}' });
      touch(file, past);
      touch(path.join(dir, 'facts.json'), past + 10);
      const stage = async (): Promise<string> => ((bodyJson(await h.get(`/api/projects/${SLUG}`)).summary as { stages: Record<string, string> }).stages.voice as string);
      expect(await stage()).toBe('fresh');
      await edit([{ id: 's1.1.3', text: text('s1.1.3') }]);
      expect(await stage()).toBe('fresh');
      await edit([{ id: 's1.1.3', text: 'Now it is different.' }]);
      expect(await stage()).toBe('stale');
    });
  });
});
