import type { WebBody, WebResponse } from './types.ts';

// Response plumbing shared by every route: the JSON error envelope, the headers every response carries and the one place that decides
// Content-Length. Routing everything through `finalize` is what makes the security headers apply to errors, redirects and files alike.

/** Largest request body the server accepts (the biggest legitimate body is a handful of edited narration lines). */
export const MAX_BODY_BYTES = 256 * 1024;

/** The only Content-Security-Policy the server sends: the page may load nothing but its own files. */
export const CONTENT_SECURITY_POLICY =
  "default-src 'self'; media-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

export const JSON_TYPE = 'application/json; charset=utf-8';
export const HTML_TYPE = 'text/html; charset=utf-8';

/** A failure the client is allowed to see. Its message is written for the page's user and never contains a file-system path. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly headers: Record<string, string>;

  constructor(status: number, code: string, message: string, headers: Record<string, string> = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

export const notFound = (): ApiError => new ApiError(404, 'not_found', 'there is nothing at this address');

export function json(status: number, data: unknown, headers: Record<string, string> = {}): WebResponse {
  return { status, headers: { 'content-type': JSON_TYPE, ...headers }, body: JSON.stringify(data) };
}

export function errorResponse(error: ApiError): WebResponse {
  return json(error.status, { error: { code: error.code, message: error.message } }, error.headers);
}

/** Documents the browser renders get the CSP; everything else is data and `nosniff` keeps it that way. */
const RENDERED_TYPES = ['text/html', 'image/svg+xml'];

function bodyLength(body: WebBody): number | null {
  if (body === null) return 0;
  if (typeof body === 'string') return Buffer.byteLength(body);
  if (Buffer.isBuffer(body)) return body.length;
  if (Symbol.asyncIterator in body) return null; // streamed (server-sent events): the length is not known up front
  return body.end - body.start + 1;
}

/** Adds the headers every response must carry. The security headers cannot be overridden by a route. */
export function finalize(response: WebResponse): WebResponse {
  const headers: Record<string, string> = {
    ...response.headers,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  };
  const type = headers['content-type'] ?? '';
  if (RENDERED_TYPES.some((t) => type.startsWith(t))) headers['content-security-policy'] = CONTENT_SECURITY_POLICY;
  const length = bodyLength(response.body);
  if (length !== null && headers['content-length'] === undefined) headers['content-length'] = String(length);
  return { status: response.status, headers, body: response.body };
}
