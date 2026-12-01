import { spawn as nodeSpawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRoutes } from './api.ts';
import { ApiError, HTML_TYPE, MAX_BODY_BYTES, errorResponse, finalize, notFound } from './http.ts';
import { createRunRegistry } from './runs.ts';
import { createGuard } from './security.ts';
import { servePage } from './static.ts';
import type { SpawnFn, WebRequest, WebResponse, WebServerOptions } from './types.ts';

// The router: a pure function from WebRequest to WebResponse. It owns the order of the checks (the security gate first, then the session,
// then the routes), which is the part that has to be right. Nothing here touches a socket, so every rule is unit-testable; the Node
// adapter in server.ts only moves bytes.

/** This package's own static/ directory (index.html, app.js, style.css, favicon.svg), unless the options say otherwise. */
const DEFAULT_STATIC_DIR = fileURLToPath(new URL('../static/', import.meta.url));

const METHODS = ['GET', 'POST', 'PUT', 'DELETE'];

/** Shown instead of the page when there is no session: no app, no data, just where to get a link that works. */
const SIGN_IN_PAGE = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>ideareel</title></head>
<body>
<h1>ideareel</h1>
<p>This page needs the link that <code>ideareel web</code> printed in your terminal. Open that link (it ends in <code>?token=...</code>) and the page will load.</p>
</body>
</html>
`;

const defaultSpawn: SpawnFn = (command, args, settings) => nodeSpawn(command, args, settings);

export interface WebApp {
  handle(req: WebRequest): Promise<WebResponse>;
  /** Stops every running child process and ends every open event stream. Call it when the server stops. */
  dispose(): void;
}

interface Target {
  /** decoded path segments; the root path "/" has none */
  segments: string[];
  query: URLSearchParams;
}

/**
 * Splits the request target into decoded segments. The path is split on literal slashes BEFORE decoding, so an encoded slash (%2F)
 * can never create a segment; ".." is not normalised away but stays a segment that the name and slug rules then refuse.
 */
function parseTarget(url: string): Target {
  if (!url.startsWith('/')) throw new ApiError(400, 'bad_request', 'the request target must be a path that starts with "/"');
  const question = url.indexOf('?');
  const rawPath = question < 0 ? url : url.slice(0, question);
  const query = new URLSearchParams(question < 0 ? '' : url.slice(question + 1));
  try {
    return { segments: rawPath === '/' ? [] : rawPath.slice(1).split('/').map(decodeURIComponent), query };
  } catch {
    throw new ApiError(400, 'bad_request', 'the request path is not valid percent-encoding');
  }
}

function checkOptions(options: WebServerOptions): void {
  if (options.host !== '127.0.0.1') throw new Error('host must be 127.0.0.1: the page is never served on another address');
  if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65_535) {
    throw new Error('port must be a number from 1 to 65535 (startWebServer resolves port 0 before it builds the router)');
  }
  if (!path.isAbsolute(options.repoRoot)) throw new Error('repoRoot must be an absolute path');
  if (options.cli.node === '' || options.cli.script === '') throw new Error('cli.node and cli.script are required');
}

export function createWebApp(options: WebServerOptions): WebApp {
  checkOptions(options);
  const guard = createGuard(options.port, options.token);
  const runs = createRunRegistry({
    repoRoot: options.repoRoot,
    cli: options.cli,
    spawn: options.spawn ?? defaultSpawn,
    now: options.now ?? Date.now,
    onError: options.onError,
  });
  const routes = createRoutes({ repoRoot: options.repoRoot, info: options.info, runs });
  const staticDir = options.staticDir ?? DEFAULT_STATIC_DIR;

  function dispatch(req: WebRequest): WebResponse {
    // 1. who is asking, and from where: refused before anything else is looked at
    guard.checkHost(req);
    guard.checkOrigin(req);
    if (!METHODS.includes(req.method)) throw new ApiError(405, 'method_not_allowed', `this server answers ${METHODS.join(', ')}`, { allow: METHODS.join(', ') });
    guard.checkMutation(req);
    if ((req.body?.length ?? 0) > MAX_BODY_BYTES || Number(req.headers['content-length'] ?? 0) > MAX_BODY_BYTES) {
      throw new ApiError(413, 'payload_too_large', `request bodies are limited to ${MAX_BODY_BYTES / 1024} KiB`, { connection: 'close' });
    }
    const { segments, query } = parseTarget(req.url);

    // 2. the one request that works without a session: the link the CLI prints. It trades the token for a cookie and redirects to
    //    a clean URL, so the token does not stay in the address bar. Only "/" accepts it; API URLs never take a token in the query.
    if (req.method === 'GET' && segments.length === 0) {
      const offered = query.get('token');
      if (offered !== null && guard.tokenMatches(offered)) return { status: 302, headers: { location: '/', 'set-cookie': guard.sessionCookie }, body: null };
    }

    // 3. everything else needs the session, and learns nothing without it (an unknown path is 401, not 404)
    if (!guard.hasSession(req)) {
      if (req.method === 'GET' && segments.length === 0) return { status: 401, headers: { 'content-type': HTML_TYPE }, body: SIGN_IN_PAGE };
      throw new ApiError(401, 'unauthorized', 'open the link that `ideareel web` printed in your terminal');
    }

    // 4. routes
    const [first, ...rest] = segments;
    if (first === 'api') return routes.api(req, rest);
    if (first === 'media') return routes.media(req, rest);
    if (req.method !== 'GET') throw new ApiError(405, 'method_not_allowed', 'this address only answers GET', { allow: 'GET' });
    const page = servePage(staticDir, `/${segments.join('/')}`);
    if (page === null) throw notFound();
    return page;
  }

  return {
    async handle(req) {
      try {
        return finalize(dispatch(req));
      } catch (error) {
        if (error instanceof ApiError) return finalize(errorResponse(error));
        try {
          options.onError?.(error);
        } catch {
          // a failing error reporter must not turn one failure into two
        }
        return finalize(errorResponse(new ApiError(500, 'internal_error', 'something went wrong inside the server')));
      }
    },
    dispose: () => runs.dispose(),
  };
}
