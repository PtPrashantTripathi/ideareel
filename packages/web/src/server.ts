import { createReadStream } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable, type Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createWebApp, type WebApp } from './app.ts';
import { MAX_BODY_BYTES } from './http.ts';
import type { WebRequest, WebResponse, WebServerOptions } from './types.ts';

// The Node adapter: it binds node:http to 127.0.0.1 and moves bytes between sockets and the router. It decides nothing (every security
// rule lives in the router) and is split into three small functions so the parts that carry logic can be tested without a socket.

/** What `toWebRequest` needs from `http.IncomingMessage`. */
export type RequestSource = Readable & { method?: string | undefined; url?: string | undefined; headers: IncomingHttpHeaders };

/** What `sendResponse` needs from `http.ServerResponse`. */
export interface ResponseSink extends Writable {
  writeHead(status: number, headers: Record<string, string>): unknown;
  flushHeaders(): void;
}

/**
 * Collects the request body, but stops one chunk past `limit`: the router answers 413 for anything over the limit, and the adapter
 * never holds more than that however much a client sends. `null` means the request had no body.
 */
export function readBody(source: Readable, limit: number = MAX_BODY_BYTES): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const done = (): void => {
      if (settled) return;
      settled = true;
      source.off('data', onData);
      resolve(size === 0 ? null : Buffer.concat(chunks));
    };
    const onData = (chunk: Buffer | string): void => {
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      chunks.push(buffer);
      size += buffer.length;
      if (size > limit) {
        source.pause();
        done();
      }
    };
    source.on('data', onData);
    source.once('end', done);
    source.once('close', done);
    source.once('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
  });
}

export async function toWebRequest(source: RequestSource): Promise<WebRequest> {
  const headers: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(source.headers)) headers[name] = Array.isArray(value) ? value.join(', ') : value;
  return { method: source.method ?? 'GET', url: source.url ?? '/', headers, body: await readBody(source) };
}

/** Writes a router response to the socket, streaming file ranges and event streams. Resolves when the response is finished or the client is gone. */
export async function sendResponse(res: ResponseSink, response: WebResponse): Promise<void> {
  const { body } = response;
  res.writeHead(response.status, response.headers);
  if (body === null) {
    res.end();
    return;
  }
  if (typeof body === 'string' || Buffer.isBuffer(body)) {
    res.end(body);
    return;
  }
  // headers first, so an event stream is "open" for the browser before its first event exists
  res.flushHeaders();
  const source = Symbol.asyncIterator in body ? Readable.from(body) : createReadStream(body.file, { start: body.start, end: body.end });
  // pipeline tears both ends down when either one closes. A browser that leaves mid-video ends the file read; one that closes an event
  // stream calls return() on the iterator, which unsubscribes from the run. Nothing keeps working for a client that has gone.
  await pipeline(source, res).catch(() => undefined);
}

async function serve(app: WebApp | undefined, req: IncomingMessage, res: ServerResponse, onError: WebServerOptions['onError']): Promise<void> {
  try {
    if (app === undefined) {
      res.writeHead(503).end();
      return;
    }
    await sendResponse(res, await app.handle(await toWebRequest(req)));
  } catch (error) {
    // app.handle never throws, so this is the adapter's own trouble: a socket that broke while the body was being read
    onError?.(error);
    if (res.headersSent) res.destroy();
    else res.writeHead(500).end();
  }
}

export interface StartedServer {
  /** `http://127.0.0.1:<port>`; append `/?token=<token>` for the link the owner opens */
  url: string;
  port: number;
  close(): Promise<void>;
}

export type StartOptions = WebServerOptions & { onListening?: (url: string) => void };

async function shutdown(server: Server, app: WebApp): Promise<void> {
  app.dispose();
  const closed = new Promise<void>((resolve, reject) => server.close((error) => (error === undefined ? resolve() : reject(error))));
  // event streams and idle keep-alive connections would otherwise hold close() open for as long as the browser likes
  server.closeAllConnections();
  await closed;
}

/** Binds 127.0.0.1 (never another interface, whatever the options say), then builds the router with the port actually obtained. */
export async function startWebServer(options: StartOptions): Promise<StartedServer> {
  const { onListening, ...appOptions } = options;
  let app: WebApp | undefined;
  const server = createServer((req, res) => void serve(app, req, res, options.onError));
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const port = (server.address() as AddressInfo).port;
  try {
    app = createWebApp({ ...appOptions, port });
  } catch (error) {
    server.close();
    throw error;
  }
  const url = `http://127.0.0.1:${port}`;
  onListening?.(url);
  const running = app;
  let closing: Promise<void> | undefined;
  return { url, port, close: () => (closing ??= shutdown(server, running)) };
}
