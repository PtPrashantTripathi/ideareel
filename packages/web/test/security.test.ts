import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWebApp, type WebServerOptions } from '../src/index.ts';
import { COOKIE, HOST, ORIGIN, PORT, TOKEN, bodyJson, bodyText, createHarness, errorCodeOf, everything, makeProject, removeTempDirs, request, tempDir, type Harness } from './helpers.ts';

// The security rules of docs/design/m2b-web.md, each tested positively (the thing that must work) and negatively (the thing that must not).
// The attacker model: any web page the owner has open, and any DNS name that resolves to 127.0.0.1.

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

describe('Host header (DNS rebinding)', () => {
  it('answers to 127.0.0.1:<port> and localhost:<port>', async () => {
    for (const host of [`127.0.0.1:${PORT}`, `localhost:${PORT}`]) {
      const res = await h.get('/api/state', { headers: { host } });
      expect(res.status).toBe(200);
    }
  });

  it.each([
    ['another name', 'evil.example'],
    ['another name with the right port', `evil.example:${PORT}`],
    ['the right address without a port', '127.0.0.1'],
    ['the wrong port on 127.0.0.1', `127.0.0.1:${PORT + 1}`],
    ['the wrong port on localhost', `localhost:${PORT + 1}`],
    ['IPv6 loopback', `[::1]:${PORT}`],
    ['the right address as a prefix of another name', `127.0.0.1:${PORT}.evil.example`],
    ['userinfo trickery', `evil.example:${PORT}@127.0.0.1`],
    ['an empty host', ''],
    ['trailing whitespace', `127.0.0.1:${PORT} `],
    ['a different case on the name', `LOCALHOST:${PORT}`],
  ])('refuses %s, even with a valid session', async (_label, host) => {
    const res = await h.get('/api/state', { headers: { host } });
    expect(res.status).toBe(403);
    expect(errorCodeOf(res)).toBe('bad_host');
  });

  it('refuses a request without a Host header', async () => {
    const res = await h.get('/api/state', { headers: { host: undefined } });
    expect(res.status).toBe(403);
  });

  it('refuses a foreign Host even on the token link, and sets no cookie', async () => {
    const res = await h.get(`/?token=${TOKEN}`, { auth: false, headers: { host: `evil.example:${PORT}` } });
    expect(res.status).toBe(403);
    expect(res.headers['set-cookie']).toBeUndefined();
  });
});

describe('Origin header (cross-site requests)', () => {
  it('lets GET through without an Origin and with this page as the Origin', async () => {
    expect((await h.get('/api/state')).status).toBe(200);
    for (const origin of [`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`]) {
      expect((await h.get('/api/state', { headers: { origin } })).status).toBe(200);
    }
  });

  it.each([
    ['another site', 'http://evil.example'],
    ['another site on this port', `http://evil.example:${PORT}`],
    ['the string null (sandboxed iframes, file://)', 'null'],
    ['another port', `http://127.0.0.1:${PORT + 1}`],
    ['https', `https://127.0.0.1:${PORT}`],
    ['a trailing slash', `http://127.0.0.1:${PORT}/`],
    ['a name that starts like ours', `http://localhost:${PORT}.evil.example`],
    ['no port', 'http://127.0.0.1'],
    ['an empty value', ''],
  ])('refuses %s', async (_label, origin) => {
    const get = await h.get('/api/state', { headers: { origin } });
    expect(get.status).toBe(403);
    expect(errorCodeOf(get)).toBe('bad_origin');
    const post = await h.post('/api/runs', { command: 'status', project: '20261130-x' }, { headers: { origin } });
    expect(post.status).toBe(403);
    expect(errorCodeOf(post)).toBe('bad_origin');
  });

  it.each(['POST', 'PUT', 'DELETE'])('requires an Origin on %s', async (method) => {
    const res = await h.app.handle(request(method, '/api/runs/abcdef123456', { headers: { origin: undefined }, json: {} }));
    expect(res.status).toBe(403);
    expect(errorCodeOf(res)).toBe('origin_required');
  });

  it.each(['POST', 'PUT', 'DELETE'])('requires a JSON content type on %s', async (method) => {
    for (const contentType of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'application/jsonx', 'text/plain; application/json', '']) {
      const res = await h.app.handle(request(method, '/api/runs', { headers: { 'content-type': contentType }, body: Buffer.from('{}') }));
      expect(res.status, `${method} with "${contentType}"`).toBe(415);
      expect(errorCodeOf(res)).toBe('unsupported_media_type');
    }
    const missing = await h.app.handle(request(method, '/api/runs', { headers: { 'content-type': undefined }, body: Buffer.from('{}') }));
    expect(missing.status).toBe(415);
  });

  it('accepts the JSON content type with parameters and in any case', async () => {
    for (const contentType of ['application/json', 'application/json; charset=utf-8', 'APPLICATION/JSON', 'application/json;charset=UTF-8']) {
      const res = await h.post('/api/runs', { command: 'nonsense' }, { headers: { 'content-type': contentType } });
      expect(res.status).toBe(400); // past the gate, refused by the command whitelist
      expect(errorCodeOf(res)).toBe('unknown_command');
    }
  });

  describe('a request without a body', () => {
    it('may omit the content type (the page cancels a run with a bare DELETE)', async () => {
      for (const method of ['DELETE', 'POST', 'PUT']) {
        const res = await h.app.handle(request(method, '/api/runs/abcdef123456', { headers: { 'content-type': undefined } }));
        expect(res.status, method).not.toBe(415);
        expect(res.status, method).not.toBe(403);
      }
      const cancel = await h.app.handle(request('DELETE', '/api/runs/abcdef123456', { headers: { 'content-type': undefined } }));
      expect([cancel.status, errorCodeOf(cancel)]).toEqual([404, 'run_not_found']); // past the gate: there is simply no such run
    });

    it('still needs the Origin of the page', async () => {
      for (const method of ['DELETE', 'POST', 'PUT']) {
        const res = await h.app.handle(request(method, '/api/runs/abcdef123456', { headers: { 'content-type': undefined, origin: undefined } }));
        expect([res.status, errorCodeOf(res)], method).toEqual([403, 'origin_required']);
        const foreign = await h.app.handle(request(method, '/api/runs/abcdef123456', { headers: { 'content-type': undefined, origin: 'http://evil.example' } }));
        expect([foreign.status, errorCodeOf(foreign)], method).toEqual([403, 'bad_origin']);
      }
    });

    it('still refuses a content type that is not JSON', async () => {
      const res = await h.app.handle(request('DELETE', '/api/runs/abcdef123456', { headers: { 'content-type': 'text/plain' } }));
      expect(res.status).toBe(415);
    });

    it('is only recognised as body-less when no body arrived and none is announced', async () => {
      const withBody = await h.app.handle(request('DELETE', '/api/runs/abcdef123456', { headers: { 'content-type': undefined }, body: Buffer.from('x') }));
      expect(withBody.status).toBe(415);
      const announced = await h.app.handle(request('DELETE', '/api/runs/abcdef123456', { headers: { 'content-type': undefined, 'content-length': '1' } }));
      expect(announced.status).toBe(415);
      const zero = await h.app.handle(request('DELETE', '/api/runs/abcdef123456', { headers: { 'content-type': undefined, 'content-length': '0' } }));
      expect(zero.status).toBe(404);
    });
  });

  it('answers a foreign origin before it looks at the content type or the session', async () => {
    const res = await h.post('/api/runs', {}, { auth: false, headers: { origin: 'http://evil.example', 'content-type': 'text/plain' } });
    expect(res.status).toBe(403);
  });

  it('never sends CORS headers, so no browser grants another site access to a response', async () => {
    const responses = [
      await h.get('/api/state'),
      await h.get('/api/state', { headers: { origin: ORIGIN } }),
      await h.get('/api/state', { headers: { origin: 'http://evil.example' } }),
      await h.app.handle(request('OPTIONS', '/api/runs', { headers: { origin: 'http://evil.example', 'access-control-request-method': 'POST' } })),
      await h.app.handle(request('OPTIONS', '/api/runs', { headers: { origin: ORIGIN } })),
    ];
    for (const res of responses) {
      expect(Object.keys(res.headers).filter((name) => name.startsWith('access-control-'))).toEqual([]);
    }
    expect(responses[3]?.status).toBe(403);
    expect(responses[4]?.status).toBe(405);
  });
});

describe('session token', () => {
  const link = `/?token=${TOKEN}`;

  it('trades the token in the link for an HttpOnly, SameSite=Strict cookie and redirects to a clean URL', async () => {
    const res = await h.get(link, { auth: false });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/');
    expect(res.headers['set-cookie']).toBe(`ideareel_token=${TOKEN}; HttpOnly; SameSite=Strict; Path=/`);
    expect(res.body).toBeNull();
  });

  it('works through the cookie it hands out', async () => {
    const exchanged = await h.get(link, { auth: false });
    const cookie = String(exchanged.headers['set-cookie']).split(';')[0];
    const res = await h.get('/api/state', { auth: false, headers: { cookie } });
    expect(res.status).toBe(200);
  });

  it.each([
    ['a wrong token of the same length', `${TOKEN.slice(0, -1)}x`],
    ['a prefix of the token', TOKEN.slice(0, 10)],
    ['the token with something appended', `${TOKEN}x`],
    ['an empty token', ''],
    ['a very long token', 'a'.repeat(5000)],
    ['the token in another case', TOKEN.toLowerCase()],
  ])('refuses %s on the link: no cookie, the sign-in page', async (_label, token) => {
    const res = await h.get(`/?token=${encodeURIComponent(token)}`, { auth: false });
    expect(res.status).toBe(401);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(res.headers['content-type']).toContain('text/html');
  });

  it('uses the first token when the link has several', async () => {
    const res = await h.get(`/?token=wrong&token=${TOKEN}`, { auth: false });
    expect(res.status).toBe(401);
  });

  it('only takes the token on GET / (never on an API URL, another page or another method)', async () => {
    expect((await h.get(`/api/state?token=${TOKEN}`, { auth: false })).status).toBe(401);
    expect((await h.get(`/index.html?token=${TOKEN}`, { auth: false })).status).toBe(401);
    expect((await h.get(`/media/20261130-x/out/a.mp4?token=${TOKEN}`, { auth: false })).status).toBe(401);
    const post = await h.post(`/?token=${TOKEN}`, {}, { auth: false });
    expect(post.status).toBe(401);
    expect(post.headers['set-cookie']).toBeUndefined();
  });

  it('serves the sign-in page, and nothing else, to a visitor without a session', async () => {
    const res = await h.get('/', { auth: false });
    expect(res.status).toBe(401);
    const html = bodyText(res);
    expect(html).toContain('ideareel web');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('app.js');
    expect(html).not.toContain(TOKEN);
  });

  it.each(['/app.js', '/style.css', '/favicon.svg', '/index.html', '/api/state', '/api/projects', '/api/projects/20261130-x', '/api/runs', '/api/runs/abcdef123456', '/api/runs/abcdef123456/events', '/media/20261130-x/out/a.mp4', '/media/20261130-x/check/a.png', '/definitely-not-a-route'])(
    'answers 401 for %s without a session (an unknown path does not give itself away either)',
    async (url) => {
      const res = await h.get(url, { auth: false });
      expect(res.status).toBe(401);
      expect(errorCodeOf(res)).toBe('unauthorized');
    },
  );

  it('refuses mutations without a session', async () => {
    expect((await h.post('/api/runs', { command: 'status', project: '20261130-x' }, { auth: false })).status).toBe(401);
    expect((await h.put('/api/projects/20261130-x/lines', { edits: [] }, { auth: false })).status).toBe(401);
    expect((await h.del('/api/runs/abcdef123456', { auth: false })).status).toBe(401);
  });

  it('accepts the token in the cookie or in x-ideareel-token', async () => {
    expect((await h.get('/api/state', { auth: false, headers: { cookie: COOKIE } })).status).toBe(200);
    expect((await h.get('/api/state', { auth: false, headers: { 'x-ideareel-token': TOKEN } })).status).toBe(200);
    expect((await h.post('/api/runs', { command: 'nonsense' }, { auth: false, headers: { 'x-ideareel-token': TOKEN } })).status).toBe(400);
  });

  it.each([
    ['a wrong cookie', { cookie: `ideareel_token=${TOKEN.slice(0, -1)}x` }],
    ['an empty cookie', { cookie: 'ideareel_token=' }],
    ['a cookie with another name', { cookie: `session=${TOKEN}` }],
    ['a cookie name that merely contains ours', { cookie: `xideareel_token=${TOKEN}` }],
    ['a quoted token', { cookie: `ideareel_token="${TOKEN}"` }],
    ['a wrong header', { 'x-ideareel-token': 'nope' }],
    ['an empty header', { 'x-ideareel-token': '' }],
    ['the token as a bearer credential', { authorization: `Bearer ${TOKEN}` }],
  ])('refuses %s', async (_label, headers) => {
    const res = await h.get('/api/state', { auth: false, headers });
    expect(res.status).toBe(401);
  });

  it('finds the right cookie among others, and a good credential next to a bad one', async () => {
    const among = await h.get('/api/state', { auth: false, headers: { cookie: `a=1; ideareel_token=${TOKEN}; b=2` } });
    expect(among.status).toBe(200);
    const stale = await h.get('/api/state', { auth: false, headers: { cookie: `ideareel_token=stale; ideareel_token=${TOKEN}` } });
    expect(stale.status).toBe(200);
    const headerRescues = await h.get('/api/state', { auth: false, headers: { cookie: 'ideareel_token=stale', 'x-ideareel-token': TOKEN } });
    expect(headerRescues.status).toBe(200);
  });

  it('serves the page to a visitor with a session', async () => {
    const res = await h.get('/');
    expect(res.status).toBe(200);
    expect(bodyText(res)).toContain('<script src="/app.js">');
  });
});

describe('response headers', () => {
  it('puts the three headers on every kind of response', async () => {
    makeProject(h.root, '20261130-demo', { 'out/a.mp4': Buffer.from('0123456789') });
    const responses = [
      await h.get('/api/state'),
      await h.get('/api/projects/20261130-nothing'),
      await h.get('/api/state', { auth: false }),
      await h.get('/', { auth: false }),
      await h.get('/api/state', { headers: { host: 'evil.example' } }),
      await h.get(`/?token=${TOKEN}`, { auth: false }),
      await h.get('/'),
      await h.get('/style.css'),
      await h.get('/media/20261130-demo/out/a.mp4'),
      await h.get('/media/20261130-demo/out/a.mp4', { headers: { range: 'bytes=0-3' } }),
      await h.get('/media/20261130-demo/out/a.mp4', { headers: { range: 'bytes=99-' } }),
      await h.get('/api/runs/abcdef123456/events'),
      await h.app.handle(request('PATCH', '/api/state')),
    ];
    expect(responses.map((r) => r.status)).toEqual([200, 404, 401, 401, 403, 302, 200, 200, 200, 206, 416, 404, 405]);
    for (const res of responses) {
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['referrer-policy']).toBe('no-referrer');
    }
  });

  it('adds the Content-Security-Policy to HTML (and SVG) and to nothing else', async () => {
    expect((await h.get('/')).headers['content-security-policy']).toBe(CSP);
    expect((await h.get('/', { auth: false })).headers['content-security-policy']).toBe(CSP);
    expect((await h.get('/favicon.svg')).headers['content-security-policy']).toBe(CSP);
    expect((await h.get('/api/state')).headers['content-security-policy']).toBeUndefined();
    expect((await h.get('/app.js')).headers['content-security-policy']).toBeUndefined();
  });

  it('declares the content type of what it sends', async () => {
    expect((await h.get('/api/state')).headers['content-type']).toBe('application/json; charset=utf-8');
    expect((await h.get('/')).headers['content-type']).toBe('text/html; charset=utf-8');
    expect((await h.get('/app.js')).headers['content-type']).toContain('javascript');
    expect((await h.get('/style.css')).headers['content-type']).toContain('text/css');
    expect((await h.get('/favicon.svg')).headers['content-type']).toBe('image/svg+xml');
  });
});

describe('the token never leaks', () => {
  it('appears nowhere in any response except the Set-Cookie of the exchange', async () => {
    makeProject(h.root, '20261130-demo', { 'out/a.mp4': Buffer.from('0123456789') });
    const responses = [
      await h.get('/api/state'),
      await h.get('/api/projects'),
      await h.get('/api/projects/20261130-demo'),
      await h.get('/api/projects/..%2F..%2Fetc'),
      await h.get('/api/runs'),
      await h.get('/'),
      await h.get('/', { auth: false }),
      await h.get(`/?token=wrong`, { auth: false }),
      await h.get('/api/state', { headers: { host: 'evil.example' } }),
      await h.get('/api/state', { headers: { origin: 'http://evil.example' } }),
      await h.get('/api/state', { auth: false, headers: { 'x-ideareel-token': TOKEN } }),
      await h.get('/media/20261130-demo/out/a.mp4'),
      await h.post('/api/runs', { command: 'nonsense' }),
      await h.app.handle(request('POST', '/api/runs', { body: Buffer.from('{not json') })),
      await h.put('/api/projects/20261130-demo/lines', { edits: [{ id: 'nope', text: 'x' }] }),
    ];
    for (const res of responses) expect(everything(res), `${res.status}`).not.toContain(TOKEN);
    const exchange = await h.get(`/?token=${TOKEN}`, { auth: false });
    expect(String(exchange.headers['set-cookie'])).toContain(TOKEN);
    expect(everything(exchange).replace(String(exchange.headers['set-cookie']), '')).not.toContain(TOKEN);
  });

  it('is never written to the console', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) => vi.spyOn(console, name).mockImplementation(() => undefined));
    try {
      await h.get(`/?token=${TOKEN}`, { auth: false });
      await h.get('/api/state', { headers: { host: 'evil.example' } });
      await h.post('/api/runs', { command: 'nonsense' });
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});

describe('request limits and shape', () => {
  const padded = (bytes: number): Buffer => {
    const head = '{"command":"nonsense"';
    return Buffer.from(`${head}${' '.repeat(bytes - head.length - 1)}}`);
  };

  it('refuses a body over 256 KiB with 413 and closes the connection', async () => {
    const res = await h.app.handle(request('POST', '/api/runs', { body: padded(256 * 1024 + 1) }));
    expect(res.status).toBe(413);
    expect(errorCodeOf(res)).toBe('payload_too_large');
    expect(res.headers.connection).toBe('close');
  });

  it('accepts a body of exactly 256 KiB', async () => {
    const res = await h.app.handle(request('POST', '/api/runs', { body: padded(256 * 1024) }));
    expect(res.status).toBe(400);
    expect(errorCodeOf(res)).toBe('unknown_command');
  });

  it('refuses on a declared Content-Length alone, before any body is read', async () => {
    const res = await h.app.handle(request('PUT', '/api/projects/20261130-x/lines', { headers: { 'content-length': String(256 * 1024 + 1) } }));
    expect(res.status).toBe(413);
  });

  it.each(['PATCH', 'OPTIONS', 'HEAD', 'TRACE', 'CONNECT', 'get'])('does not implement %s', async (method) => {
    const res = await h.app.handle(request(method, '/api/state'));
    expect(res.status).toBe(405);
    expect(res.headers.allow).toBe('GET, POST, PUT, DELETE');
  });

  it('tells which method a known address does answer', async () => {
    makeProject(h.root, '20261130-demo');
    expect((await h.app.handle(request('PUT', '/api/state', { json: {} }))).headers.allow).toBe('GET');
    expect((await h.get('/api/projects/20261130-demo/lines')).headers.allow).toBe('PUT');
    expect((await h.put('/api/runs', {})).headers.allow).toBe('GET, POST');
    expect((await h.post('/api/runs/abcdef123456', {})).headers.allow).toBe('GET, DELETE');
    expect((await h.post('/app.js', {})).headers.allow).toBe('GET');
  });

  it.each([
    ['an absolute-form target', `http://127.0.0.1:${PORT}/api/state`],
    ['an empty target', ''],
    ['an asterisk', '*'],
    ['a relative path', 'api/state'],
    ['broken percent-encoding', '/api/%zz'],
    ['truncated percent-encoding', '/api/projects/%E0%A4%A'],
  ])('rejects %s with 400', async (_label, url) => {
    const res = await h.get(url);
    expect(res.status).toBe(400);
    expect(errorCodeOf(res)).toBe('bad_request');
  });

  it('answers an unknown path with 404 once the session is valid', async () => {
    for (const url of ['/nope', '/api', '/api/', '/api/nope', '/api/state/extra', '/media', '/media/20261130-x', '//api/state', '/api//state']) {
      const res = await h.get(url);
      expect(res.status, url).toBe(404);
    }
  });
});

describe('errors never leak paths or stack traces', () => {
  const leaks = (text: string): boolean => text.includes(h.root) || /\/Users\/|\/private\/|\/tmp\/|\bat \S+ \(|node_modules|\.ts:\d+/.test(text);

  it('keeps every refusal free of file-system paths', async () => {
    makeProject(h.root, '20261130-demo');
    const responses = [
      await h.get('/api/projects/20261130-missing'),
      await h.get('/api/projects/..'),
      await h.get('/media/20261130-demo/out/missing.mp4'),
      await h.get('/media/20261130-demo/out/..'),
      await h.get('/media/20261130-demo/out/passwd'),
      await h.put('/api/projects/20261130-demo/lines', { edits: [{ id: 's9.9.9', text: 'x' }] }),
      await h.post('/api/runs', { command: 'voice', project: '20261130-missing' }),
      await h.app.handle(request('POST', '/api/runs', { body: Buffer.from('{ nope') })),
      await h.get('/definitely-not-here'),
    ];
    for (const res of responses) {
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(leaks(everything(res)), everything(res)).toBe(false);
    }
  });

  it('answers 500 without detail when the server itself fails, and hands the error to onError', async () => {
    const failing = createHarness({
      spawn: () => {
        throw new Error(`spawn ${h.root}/node EACCES at /Users/someone/secret.ts:12`);
      },
    });
    makeProject(failing.root, '20261130-demo');
    const res = await failing.post('/api/runs', { command: 'status', project: '20261130-demo' });
    expect(res.status).toBe(500);
    expect(errorCodeOf(res)).toBe('spawn_failed');
    expect(everything(res)).not.toContain('/Users/someone');
    expect(everything(res)).not.toContain(failing.root);
    expect(failing.errors).toHaveLength(1);
    failing.app.dispose();

    const broken = createHarness({
      info: {
        toJSON() {
          throw new Error(`cannot serialise ${h.root}`);
        },
      } as unknown as WebServerOptions['info'],
    });
    const state = await broken.get('/api/state');
    expect(state.status).toBe(500);
    expect(errorCodeOf(state)).toBe('internal_error');
    expect(bodyJson(state).error).toEqual({ code: 'internal_error', message: 'something went wrong inside the server' });
    expect(broken.errors).toHaveLength(1);
    broken.app.dispose();
  });

  it('survives an onError that throws', async () => {
    const broken = createHarness({
      info: {
        toJSON() {
          throw new Error('boom');
        },
      } as unknown as WebServerOptions['info'],
      onError: () => {
        throw new Error('the reporter failed too');
      },
    });
    expect((await broken.get('/api/state')).status).toBe(500);
    broken.app.dispose();
  });
});

describe('createWebApp refuses to be built unsafely', () => {
  const base = (): WebServerOptions => ({
    repoRoot: tempDir(),
    host: '127.0.0.1',
    port: PORT,
    token: TOKEN,
    cli: { node: 'node', script: 'bin.ts', env: {} },
    info: { engines: [], anthropicKeyPresent: false, limits: { minS: 60, maxS: 180, defaultS: 90 }, model: 'm', maxCostUsd: 1, confirmAboveUsd: 1 },
  });

  it('builds with valid options', () => {
    expect(() => createWebApp(base()).dispose()).not.toThrow();
  });

  it.each([
    ['any host but 127.0.0.1', { host: '0.0.0.0' }],
    ['localhost as the bind host', { host: 'localhost' }],
    ['an IPv6 host', { host: '::1' }],
    ['port 0 (the adapter resolves it first)', { port: 0 }],
    ['a port above 65535', { port: 70_000 }],
    ['a fractional port', { port: 80.5 }],
    ['a short token', { token: 'short' }],
    ['a 21-character token (under 128 bits of base64url)', { token: 'a'.repeat(21) }],
    ['a token with characters that need cookie escaping', { token: `${'a'.repeat(30)};x=y` }],
    ['an empty token', { token: '' }],
    ['a relative repository root', { repoRoot: 'relative/dir' }],
    ['an empty CLI script', { cli: { node: 'node', script: '', env: {} } }],
  ])('rejects %s', (_label, change) => {
    expect(() => createWebApp({ ...base(), ...change } as unknown as WebServerOptions)).toThrow();
  });

  it('accepts base64url and hex tokens of 128 bits', () => {
    for (const token of ['A'.repeat(22), 'a1b2c3d4'.repeat(4), 'Zm9vYmFyLV8'.repeat(3)]) {
      expect(() => createWebApp({ ...base(), token }).dispose()).not.toThrow();
    }
  });

  it('does not take a different token, host or port than the ones it was built with', async () => {
    const other = createHarness({ port: PORT + 5, token: 'B'.repeat(32) });
    const wrongHost = await other.app.handle(request('GET', '/api/state', { headers: { host: HOST, cookie: `ideareel_token=${'B'.repeat(32)}` } }));
    expect(wrongHost.status).toBe(403);
    const wrongToken = await other.app.handle(request('GET', '/api/state', { headers: { host: `127.0.0.1:${PORT + 5}` } }));
    expect(wrongToken.status).toBe(401);
    other.app.dispose();
  });
});
