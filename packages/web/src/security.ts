import { createHash, timingSafeEqual } from 'node:crypto';
import { ApiError } from './http.ts';
import type { WebRequest } from './types.ts';

// The gate every request passes before any route runs. Threat model: the server is reachable by any web page the owner has open
// (a browser will happily send a request to 127.0.0.1) and by any DNS name that resolves to 127.0.0.1. So it checks
//   1. the Host header          - a rebound DNS name arrives with the attacker's name in Host;
//   2. the Origin header        - a cross-site fetch or form post arrives with the attacker's origin;
//   3. mutations need an Origin and, when they carry a body, a JSON content type - a form post cannot send either, and a cross-site
//      fetch with a JSON content type needs a CORS preflight that this server never approves (it sends no Access-Control-* headers);
//   4. a session token         - unguessable, handed over once through the link the CLI prints, then kept in an HttpOnly cookie.

export const SESSION_COOKIE = 'ideareel_token';
export const TOKEN_HEADER = 'x-ideareel-token';

/** base64url or hex of at least 128 bits is 22+ characters; the alphabet is cookie-safe, so the token needs no encoding. */
const TOKEN_FORMAT = /^[A-Za-z0-9_-]{22,128}$/;
const MUTATING_METHODS = new Set(['POST', 'PUT', 'DELETE']);

const digest = (value: string): Buffer => createHash('sha256').update(value).digest();

function mediaType(contentType: string | undefined): string {
  return (contentType?.split(';')[0] ?? '').trim().toLowerCase();
}

/** True when the request carries a body, or says it does. */
function hasBody(req: WebRequest): boolean {
  return (req.body?.length ?? 0) > 0 || Number(req.headers['content-length'] ?? 0) > 0;
}

/** The values of every cookie called `name` (a stale cookie listed first must not hide a good one). */
function cookieValues(header: string | undefined, name: string): string[] {
  const values: string[] = [];
  for (const part of (header ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) values.push(part.slice(eq + 1).trim());
  }
  return values;
}

export interface Guard {
  /** the Set-Cookie value that starts a session */
  readonly sessionCookie: string;
  /** 403 unless the Host header is this server's own address (DNS-rebinding defence) */
  checkHost(req: WebRequest): void;
  /** 403 when an Origin header is present and is not this page */
  checkOrigin(req: WebRequest): void;
  /** POST, PUT and DELETE only: 403 without an Origin, 415 unless the content type is JSON (a request without a body may omit it) */
  checkMutation(req: WebRequest): void;
  /** true when the request carries the session token in the cookie or in the `x-ideareel-token` header */
  hasSession(req: WebRequest): boolean;
  tokenMatches(candidate: string): boolean;
}

export function createGuard(port: number, token: string): Guard {
  if (!TOKEN_FORMAT.test(token)) {
    throw new Error('the session token must be 22-128 characters from A-Z a-z 0-9 _ - (for example crypto.randomBytes(24).toString("base64url"))');
  }
  const expected = digest(token);
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const origins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);

  // Hashing both sides first gives timingSafeEqual equal-length inputs whatever the caller sent, and hides the token's length too.
  const tokenMatches = (candidate: string): boolean => timingSafeEqual(digest(candidate), expected);

  return {
    sessionCookie: `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/`,

    checkHost(req) {
      if (!hosts.has(req.headers.host ?? '')) {
        throw new ApiError(403, 'bad_host', `unexpected Host header: this server only answers to 127.0.0.1:${port} and localhost:${port}`);
      }
    },

    checkOrigin(req) {
      const origin = req.headers.origin;
      if (origin !== undefined && !origins.has(origin)) {
        throw new ApiError(403, 'bad_origin', 'cross-origin request refused: the Origin header must be this page');
      }
    },

    checkMutation(req) {
      if (!MUTATING_METHODS.has(req.method)) return;
      if (req.headers.origin === undefined) {
        throw new ApiError(403, 'origin_required', 'requests that change anything must come from the page itself (no Origin header was sent)');
      }
      // A content type that is present must say JSON. A request without a body (the page's DELETE that cancels a run) has nothing to
      // label, so it may omit the header: it still needs the Origin above, and a cross-site DELETE would need a CORS preflight that
      // this server never approves. A request WITH a body and no content type is refused, as a form post would be.
      const contentType = req.headers['content-type'];
      if (contentType === undefined ? hasBody(req) : mediaType(contentType) !== 'application/json') {
        throw new ApiError(415, 'unsupported_media_type', 'send the body as application/json');
      }
    },

    hasSession(req) {
      const candidates = cookieValues(req.headers.cookie, SESSION_COOKIE);
      const headerToken = req.headers[TOKEN_HEADER];
      if (headerToken !== undefined) candidates.push(headerToken);
      return candidates.some((candidate) => tokenMatches(candidate));
    },

    tokenMatches,
  };
}
