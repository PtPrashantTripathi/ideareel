import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GOLDEN, bodyJson, bodyText, createHarness, errorCodeOf, everything, makeProject, removeTempDirs, request, tempDir, writeFiles, type Harness } from './helpers.ts';

// Serving the files of a project (GET /media/:slug/out/:name and /media/:slug/check/:name): Range requests for the <video> element,
// content types, and the refusals (names, symlinks, other directories).

const SLUG = '20261130-media';
const SIZE = 100;
const BYTES = Buffer.from(Array.from({ length: SIZE }, (_, i) => i));

let h: Harness;
let dir: string;

beforeEach(() => {
  h = createHarness();
  dir = makeProject(h.root, SLUG, { 'out/a.mp4': BYTES });
});
afterEach(() => {
  h.app.dispose();
  removeTempDirs();
});

const video = (range?: string, extra: Record<string, string> = {}) => h.get(`/media/${SLUG}/out/a.mp4`, { headers: { ...(range === undefined ? {} : { range }), ...extra } });
const file = (...names: string[]): string => path.join(dir, ...names);

describe('the whole file', () => {
  it('is sent with its length, its type and a promise of ranges', async () => {
    const res = await video();
    expect(res.status).toBe(200);
    expect(res.headers).toMatchObject({ 'content-type': 'video/mp4', 'content-length': '100', 'accept-ranges': 'bytes' });
    expect(res.headers['content-range']).toBeUndefined();
    expect(res.body).toEqual({ file: file('out', 'a.mp4'), start: 0, end: 99, size: 100 });
  });

  it('ignores a query string', async () => {
    expect((await h.get(`/media/${SLUG}/out/a.mp4?t=12&cache=no`)).status).toBe(200);
  });

  it('is an empty body, not a range, for an empty file', async () => {
    writeFileSync(file('out', 'empty.srt'), '');
    const res = await h.get(`/media/${SLUG}/out/empty.srt`);
    expect(res.status).toBe(200);
    expect(res.headers['content-length']).toBe('0');
    expect(bodyText(res)).toBe('');
  });
});

describe('Range requests (a <video> seeks with them)', () => {
  it.each([
    ['the first bytes', 'bytes=0-9', 0, 9],
    ['everything from an offset', 'bytes=10-', 10, 99],
    ['what Chrome asks for first', 'bytes=0-', 0, 99],
    ['the last bytes', 'bytes=-10', 90, 99],
    ['a suffix longer than the file', 'bytes=-1000', 0, 99],
    ['an end past the file', 'bytes=90-1000', 90, 99],
    ['one byte', 'bytes=0-0', 0, 0],
    ['the last byte', 'bytes=99-99', 99, 99],
    ['the last byte, open-ended', 'bytes=99-', 99, 99],
    ['spaces around the header', '  bytes=5-6  ', 5, 6],
  ])('answers 206 for %s', async (_label, range, start, end) => {
    const res = await video(range);
    expect(res.status).toBe(206);
    expect(res.headers['content-range']).toBe(`bytes ${start}-${end}/100`);
    expect(res.headers['content-length']).toBe(String(end - start + 1));
    expect(res.headers['accept-ranges']).toBe('bytes');
    expect(res.headers['content-type']).toBe('video/mp4');
    expect(res.body).toEqual({ file: file('out', 'a.mp4'), start, end, size: 100 });
  });

  it.each([
    ['a start at the end of the file', 'bytes=100-'],
    ['a start past the end of the file', 'bytes=200-300'],
    ['a range that starts after the end', 'bytes=100-120'],
    ['an empty suffix', 'bytes=-0'],
  ])('answers 416 for %s, and says how long the file is', async (_label, range) => {
    const res = await video(range);
    expect(res.status).toBe(416);
    expect(res.headers['content-range']).toBe('bytes */100');
    expect(res.headers['accept-ranges']).toBe('bytes');
    expect(errorCodeOf(res)).toBe('range_not_satisfiable');
  });

  it.each([
    ['text', 'bytes=abc'],
    ['an inverted range', 'bytes=5-2'],
    ['several ranges', 'bytes=0-1,5-6'],
    ['another unit', 'items=0-5'],
    ['a dash only', 'bytes=-'],
    ['nothing after the unit', 'bytes='],
    ['no unit', '0-5'],
    ['too many dashes', 'bytes=1-2-3'],
    ['a negative start', 'bytes=-5-10'],
    ['a number too large to be exact', 'bytes=99999999999999999999-'],
    ['a decimal', 'bytes=1.5-3'],
    ['a hex number', 'bytes=0x1-0x5'],
  ])('ignores a Range header that is %s and sends the whole file', async (_label, range) => {
    const res = await video(range);
    expect(res.status).toBe(200);
    expect(res.headers['content-range']).toBeUndefined();
    expect(res.body).toEqual({ file: file('out', 'a.mp4'), start: 0, end: 99, size: 100 });
  });

  it('ignores Range when If-Range is present, because no validator is ever issued that it could match', async () => {
    const res = await video('bytes=0-9', { 'if-range': '"abc"' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ file: file('out', 'a.mp4'), start: 0, end: 99, size: 100 });
  });

  it('says 416 to any range on an empty file', async () => {
    writeFileSync(file('out', 'empty.srt'), '');
    const res = await h.get(`/media/${SLUG}/out/empty.srt`, { headers: { range: 'bytes=0-' } });
    expect(res.status).toBe(416);
    expect(res.headers['content-range']).toBe('bytes */0');
  });
});

describe('content types', () => {
  it.each([
    ['a.mp4', 'video/mp4'],
    ['UPPER.MP4', 'video/mp4'],
    ['a.16x9.srt', 'text/plain; charset=utf-8'],
    ['a.16x9.vtt', 'text/vtt; charset=utf-8'],
    ['credits.txt', 'text/plain; charset=utf-8'],
    ['qa.16x9.json', 'application/json; charset=utf-8'],
    ['frame.png', 'image/png'],
  ])('%s is served as %s', async (name, type) => {
    writeFiles(dir, { [`out/${name}`]: 'content' });
    const res = await h.get(`/media/${SLUG}/out/${name}`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe(type);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it('serves contact sheets from work/check/, and only PNG files', async () => {
    writeFiles(dir, { 'work/check/contact-sheet.landscape.png': 'png', 'work/check/report.json': '{}', 'work/check/notes.txt': 'x' });
    const sheet = await h.get(`/media/${SLUG}/check/contact-sheet.landscape.png`);
    expect(sheet.status).toBe(200);
    expect(sheet.headers['content-type']).toBe('image/png');
    expect(sheet.body).toEqual({ file: file('work', 'check', 'contact-sheet.landscape.png'), start: 0, end: 2, size: 3 });
    expect((await h.get(`/media/${SLUG}/check/report.json`)).status).toBe(404);
    expect((await h.get(`/media/${SLUG}/check/notes.txt`)).status).toBe(404);
  });

  it('does not serve a file from the other area', async () => {
    writeFiles(dir, { 'work/check/sheet.png': 'png' });
    expect((await h.get(`/media/${SLUG}/out/sheet.png`)).status).toBe(404);
    expect((await h.get(`/media/${SLUG}/check/a.mp4`)).status).toBe(404);
  });

  it('serves nothing with an extension that is not on the list', async () => {
    writeFiles(dir, { 'out/run.sh': '#!/bin/sh', 'out/page.html': '<script>1</script>', 'out/image.svg': '<svg/>', 'out/data.bin': 'x', 'out/noextension': 'x', 'out/a.mp4.exe': 'x' });
    for (const name of ['run.sh', 'page.html', 'image.svg', 'data.bin', 'noextension', 'a.mp4.exe']) {
      expect((await h.get(`/media/${SLUG}/out/${name}`)).status, name).toBe(404);
    }
  });
});

describe('names are checked, and files stay inside their directory', () => {
  it.each([
    ['dot-dot', '..'],
    ['a single dot', '.'],
    ['a dot file', '.env'],
    ['a hidden video', '.hidden.mp4'],
    ['an encoded slash', 'a%2Fb.mp4'],
    ['an encoded backslash', 'a%5Cb.mp4'],
    ['a traversal in one segment', '..%2F..%2Fstoryboard.json'],
    ['a double-encoded traversal', '%252e%252e%252fstoryboard.json'],
    ['a space', 'a%20b.mp4'],
    ['a NUL', 'a.mp4%00.png'],
    ['a name that is too long', `${'a'.repeat(117)}.mp4`],
    ['a colon', 'a:b.mp4'],
    ['a wildcard', '*.mp4'],
    ['a unicode look-alike of a dot', 'a․mp4'],
    ['nothing', ''],
  ])('refuses %s with 400', async (_label, name) => {
    const res = await h.get(`/media/${SLUG}/out/${name}`);
    expect(res.status).toBe(400);
    expect(errorCodeOf(res)).toBe('invalid_name');
    expect(everything(res)).not.toContain(h.root);
  });

  it('accepts a name of 120 characters', async () => {
    const name = `${'a'.repeat(116)}.mp4`;
    expect(name).toHaveLength(120);
    writeFiles(dir, { [`out/${name}`]: 'v' });
    expect((await h.get(`/media/${SLUG}/out/${name}`)).status).toBe(200);
  });

  it('cannot reach a file with a path instead of a name', async () => {
    writeFiles(dir, { 'out/sub/inner.mp4': 'v', 'work/check/landscape/001.png': 'p' });
    for (const url of [`/media/${SLUG}/out/sub/inner.mp4`, `/media/${SLUG}/check/landscape/001.png`, `/media/${SLUG}/out/../storyboard.json`, `/media/${SLUG}/out/./a.mp4`, `/media/../../etc/passwd`, `/media/${SLUG}/../${SLUG}/out/a.mp4`]) {
      const res = await h.get(url);
      expect([400, 404], url).toContain(res.status);
      expect(everything(res), url).not.toContain('"scenes"');
    }
  });

  it('does not serve a directory, even one named like a video', async () => {
    mkdirSync(file('out', 'folder.mp4'));
    expect((await h.get(`/media/${SLUG}/out/folder.mp4`)).status).toBe(404);
  });

  it('answers 404 for what is not there', async () => {
    for (const url of [`/media/${SLUG}/out/missing.mp4`, `/media/${SLUG}/work/a.mp4`, `/media/${SLUG}/storyboard.json`, `/media/${SLUG}/out`, `/media/${SLUG}`, `/media`, `/media/20261130-nothing/out/a.mp4`]) {
      expect((await h.get(url)).status, url).toBe(404);
    }
  });

  it('answers 400 for a project name that is not one', async () => {
    for (const slug of ['UPPER', '..', '-x', 'a b']) expect((await h.get(`/media/${encodeURIComponent(slug)}/out/a.mp4`)).status, slug).toBe(400);
  });

  it('only answers GET', async () => {
    for (const method of ['POST', 'PUT', 'DELETE']) {
      const res = await h.app.handle(request(method, `/media/${SLUG}/out/a.mp4`));
      expect(res.status, method).toBe(405);
      expect(res.headers.allow).toBe('GET');
    }
  });

  describe('symlinks', () => {
    it('refuses a file that is a symlink to something outside the project', async () => {
      const outside = tempDir();
      writeFiles(outside, { 'secret.mp4': 'SECRET', 'secret.txt': 'SECRET', 'secret.png': 'SECRET' });
      symlinkSync(path.join(outside, 'secret.mp4'), file('out', 'leak.mp4'));
      symlinkSync(path.join(outside, 'secret.txt'), file('out', 'leak.txt'));
      mkdirSync(file('work', 'check'), { recursive: true });
      symlinkSync(path.join(outside, 'secret.png'), file('work', 'check', 'leak.png'));
      for (const url of [`/media/${SLUG}/out/leak.mp4`, `/media/${SLUG}/out/leak.txt`, `/media/${SLUG}/check/leak.png`]) {
        const res = await h.get(url);
        expect(res.status, url).toBe(404);
        expect(everything(res)).not.toContain('SECRET');
      }
    });

    it('refuses a symlink to another file of the same project when that file is outside the directory it is served from', async () => {
      symlinkSync(file('storyboard.json'), file('out', 'story.json'));
      const res = await h.get(`/media/${SLUG}/out/story.json`);
      expect(res.status).toBe(404);
      expect(everything(res)).not.toContain('"scenes"');
    });

    it('refuses everything when out/ itself is a symlink to somewhere else', async () => {
      const outside = tempDir();
      writeFiles(outside, { 'a.mp4': 'SECRET' });
      const other = makeProject(h.root, '20261130-linked-out');
      symlinkSync(outside, path.join(other, 'out'));
      const res = await h.get('/media/20261130-linked-out/out/a.mp4');
      expect(res.status).toBe(404);
      expect(everything(res)).not.toContain('SECRET');
    });

    it('refuses everything when work/check is a symlink to somewhere else', async () => {
      const outside = tempDir();
      writeFiles(outside, { 'sheet.png': 'SECRET' });
      const other = makeProject(h.root, '20261130-linked-check');
      mkdirSync(path.join(other, 'work'));
      symlinkSync(outside, path.join(other, 'work', 'check'));
      expect((await h.get('/media/20261130-linked-check/check/sheet.png')).status).toBe(404);
    });

    it('refuses a project directory that is a symlink', async () => {
      const outside = tempDir();
      writeFiles(outside, { 'out/a.mp4': 'SECRET', 'storyboard.json': GOLDEN });
      symlinkSync(outside, path.join(h.videos, '20261130-linked-project'));
      expect((await h.get('/media/20261130-linked-project/out/a.mp4')).status).toBe(404);
    });

    it('refuses a symlink that points nowhere', async () => {
      symlinkSync(file('out', 'does-not-exist.mp4'), file('out', 'dangling.mp4'));
      expect((await h.get(`/media/${SLUG}/out/dangling.mp4`)).status).toBe(404);
    });

    it('serves a symlink that stays inside the directory, from its real location', async () => {
      symlinkSync(file('out', 'a.mp4'), file('out', 'alias.mp4'));
      const res = await h.get(`/media/${SLUG}/out/alias.mp4`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ file: file('out', 'a.mp4'), start: 0, end: 99, size: 100 });
    });
  });

  it('only ever names a real path inside the project in the body it hands to the adapter', async () => {
    const res = await video('bytes=5-9');
    const body = res.body as { file: string };
    expect(body.file.startsWith(`${dir}${path.sep}`)).toBe(true);
    expect(bodyJson(await h.get(`/api/projects/${SLUG}`)).files).toEqual([{ name: 'a.mp4', bytes: 100, area: 'out' }]);
  });
});
