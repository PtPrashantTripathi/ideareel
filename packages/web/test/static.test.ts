import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bodyText, createHarness, errorCodeOf, everything, removeTempDirs, request, tempDir, writeFiles, type Harness } from './helpers.ts';

// Serving the page: exactly four files from a fixed table (index.html at / and at /index.html, app.js, style.css, favicon.svg),
// whatever else is in the static directory, with no directory listing and no way out of the directory.

const CSP =
  "default-src 'self'; media-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

let h: Harness;
beforeEach(() => {
  h = createHarness();
});
afterEach(() => {
  h.app.dispose();
  removeTempDirs();
});

describe('the four page files', () => {
  it.each([
    ['/', 'text/html; charset=utf-8', '<!doctype html><title>ideareel</title><script src="/app.js"></script>\n'],
    ['/index.html', 'text/html; charset=utf-8', '<!doctype html><title>ideareel</title><script src="/app.js"></script>\n'],
    ['/app.js', 'text/javascript; charset=utf-8', 'console.log("page");\n'],
    ['/style.css', 'text/css; charset=utf-8', 'body { margin: 0 }\n'],
    ['/favicon.svg', 'image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg"/>\n'],
  ])('%s is served as %s', async (url, type, content) => {
    const res = await h.get(url);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe(type);
    expect(res.headers['content-length']).toBe(String(Buffer.byteLength(content)));
    expect(bodyText(res)).toBe(content);
  });

  it('sends the Content-Security-Policy with the page and the icon (documents a browser renders), and with nothing else', async () => {
    expect((await h.get('/')).headers['content-security-policy']).toBe(CSP);
    expect((await h.get('/favicon.svg')).headers['content-security-policy']).toBe(CSP);
    expect((await h.get('/app.js')).headers['content-security-policy']).toBeUndefined();
    expect((await h.get('/style.css')).headers['content-security-policy']).toBeUndefined();
  });

  it('ignores a query string', async () => {
    expect((await h.get('/app.js?v=3')).status).toBe(200);
    expect((await h.get('/?utm=x')).status).toBe(200);
  });

  it('answers 405 to anything but GET', async () => {
    for (const method of ['POST', 'PUT', 'DELETE']) {
      const res = await h.app.handle(request(method, '/app.js', { json: {} }));
      expect([res.status, res.headers.allow], method).toEqual([405, 'GET']);
    }
  });
});

describe('nothing else is served', () => {
  beforeEach(() => {
    writeFiles(h.staticDir, {
      'secret.txt': 'SECRET',
      'notes.md': 'SECRET',
      '.hidden': 'SECRET',
      '.env': 'SECRET',
      'package.json': '{"secret":true}',
      'app.js.map': 'SECRET',
      'app.js.bak': 'SECRET',
      'other.js': 'SECRET',
      'logo.png': 'SECRET',
      'sub/app.js': 'SECRET',
      'sub/index.html': 'SECRET',
    });
  });

  it.each([
    '/secret.txt',
    '/notes.md',
    '/.hidden',
    '/.env',
    '/package.json',
    '/app.js.map',
    '/app.js.bak',
    '/other.js',
    '/logo.png',
    '/sub/app.js',
    '/sub/index.html',
    '/sub',
    '/sub/',
    '/Index.html',
    '/APP.JS',
    '/app.js/',
    '/index.html/',
    '//app.js',
    '/./app.js',
    '/static/app.js',
    '/app.js%00',
    '/app.js%2f',
    '/%2e%2e/app.js',
    '/..%2fapp.js',
    '/app.js;x',
    '/favicon.ico',
    '/robots.txt',
  ])('answers 404 for %s', async (url) => {
    const res = await h.get(url);
    expect(res.status, url).toBe(404);
    expect(everything(res), url).not.toContain('SECRET');
  });

  it('never lists a directory: with no index.html the root is a plain 404', async () => {
    rmSync(path.join(h.staticDir, 'index.html'));
    const res = await h.get('/');
    expect(res.status).toBe(404);
    expect(errorCodeOf(res)).toBe('not_found');
    for (const name of ['app.js', 'style.css', 'secret.txt', 'sub']) expect(everything(res)).not.toContain(name);
  });

  it('answers 404 for a page file that is missing, and for a static directory that does not exist', async () => {
    rmSync(path.join(h.staticDir, 'style.css'));
    expect((await h.get('/style.css')).status).toBe(404);
    rmSync(h.staticDir, { recursive: true });
    for (const url of ['/', '/app.js', '/style.css', '/favicon.svg']) expect((await h.get(url)).status, url).toBe(404);
  });

  it('answers 404 for a page file that is a directory', async () => {
    rmSync(path.join(h.staticDir, 'favicon.svg'));
    mkdirSync(path.join(h.staticDir, 'favicon.svg'));
    expect((await h.get('/favicon.svg')).status).toBe(404);
  });
});

describe('symlinks', () => {
  it('does not follow a page file that is a symlink to something outside the static directory', async () => {
    const outside = tempDir();
    writeFiles(outside, { 'evil.js': 'SECRET' });
    rmSync(path.join(h.staticDir, 'app.js'));
    symlinkSync(path.join(outside, 'evil.js'), path.join(h.staticDir, 'app.js'));
    const res = await h.get('/app.js');
    expect(res.status).toBe(404);
    expect(everything(res)).not.toContain('SECRET');
  });

  it('serves a page file that is a symlink to another file inside the static directory', async () => {
    writeFileSync(path.join(h.staticDir, 'real.css'), 'body { color: red }\n');
    rmSync(path.join(h.staticDir, 'style.css'));
    symlinkSync(path.join(h.staticDir, 'real.css'), path.join(h.staticDir, 'style.css'));
    const res = await h.get('/style.css');
    expect(res.status).toBe(200);
    expect(bodyText(res)).toBe('body { color: red }\n');
  });

  it('works when the static directory itself is a symlink (the repository may be reached through one)', async () => {
    const link = path.join(h.root, 'static-link');
    symlinkSync(h.staticDir, link);
    const other = createHarness({ staticDir: link });
    expect((await other.get('/app.js')).status).toBe(200);
    other.app.dispose();
  });
});
