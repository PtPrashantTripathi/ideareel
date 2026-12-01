import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { finished } from 'node:stream/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as web from '../src/index.ts';
import { readBody, sendResponse, toWebRequest, type RequestSource, type ResponseSink } from '../src/server.ts';
import { createHarness, makeProject, removeTempDirs, settle, startRun, tempDir } from './helpers.ts';

// The Node adapter, without a socket: the three functions that carry its logic (reading a body with a cap, building a WebRequest,
// writing a WebResponse with streaming) run against stand-ins for IncomingMessage and ServerResponse. Binding 127.0.0.1 itself
// (`startWebServer`) is a dozen lines around node:http and is exercised by the main session outside the sandbox.

afterEach(() => {
  vi.useRealTimers();
  removeTempDirs();
});

/** A ServerResponse stand-in: records the status line, the headers, the order of the calls and every byte written. */
class FakeSink extends Writable implements ResponseSink {
  status: number | undefined;
  headers: Record<string, string> = {};
  readonly order: string[] = [];
  private readonly chunks: Buffer[] = [];

  constructor() {
    super({ highWaterMark: 8 }); // tiny, so that writes really do wait for the sink
  }

  writeHead(status: number, headers: Record<string, string>): this {
    this.status = status;
    this.headers = headers;
    this.order.push('writeHead');
    return this;
  }

  flushHeaders(): void {
    this.order.push('flushHeaders');
  }

  _write(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    this.order.push('write');
    this.chunks.push(Buffer.from(chunk));
    callback();
  }

  get bytes(): Buffer {
    return Buffer.concat(this.chunks);
  }
}

const source = (chunks: (Buffer | string)[], extra: Partial<RequestSource> = {}): RequestSource => Object.assign(Readable.from(chunks), { headers: {}, ...extra }) as RequestSource;

describe('readBody', () => {
  it('collects the chunks into one buffer', async () => {
    expect((await readBody(source([Buffer.from('hel'), Buffer.from('lo')])))?.toString()).toBe('hello');
  });

  it('answers null for a request without a body', async () => {
    expect(await readBody(source([]))).toBeNull();
  });

  it('accepts text chunks', async () => {
    expect((await readBody(source(['a', 'b'])))?.toString()).toBe('ab');
  });

  it('stops reading one chunk past the limit and leaves the rest of the upload unread', async () => {
    const stream = source(Array.from({ length: 10 }, () => Buffer.alloc(100, 1)));
    const body = await readBody(stream, 250);
    expect(body?.length).toBe(300); // over the limit, so the router answers 413; never more than one chunk over
    expect(stream.isPaused()).toBe(true);
    expect(stream.readableLength).toBeGreaterThan(0);
  });

  it('does not stop at exactly the limit', async () => {
    const body = await readBody(source([Buffer.alloc(100), Buffer.alloc(150)]), 250);
    expect(body?.length).toBe(250);
  });

  it('rejects when the request breaks', async () => {
    const broken = new Readable({ read() {} }) as RequestSource;
    const pending = readBody(broken);
    broken.destroy(new Error('socket reset'));
    await expect(pending).rejects.toThrow('socket reset');
  });

  it('settles with what arrived when the connection closes early', async () => {
    const early = new Readable({ read() {} });
    const pending = readBody(early);
    early.push(Buffer.from('par'));
    await settle();
    early.emit('close');
    expect((await pending)?.toString()).toBe('par');
  });
});

describe('toWebRequest', () => {
  it('carries the method, the target, the headers and the body', async () => {
    const request = await toWebRequest(source([Buffer.from('{"a":1}')], { method: 'PUT', url: '/api/x?y=1', headers: { host: '127.0.0.1:1', 'content-type': 'application/json' } }));
    expect(request).toEqual({ method: 'PUT', url: '/api/x?y=1', headers: { host: '127.0.0.1:1', 'content-type': 'application/json' }, body: Buffer.from('{"a":1}') });
  });

  it('joins a repeated header with a comma, so a doubled Origin cannot match', async () => {
    // Node types `origin` as a string, but a client can send it twice and the parser then hands over a list
    const doubled = { origin: ['http://127.0.0.1:1', 'http://evil.example'], cookie: 'a=b' } as unknown as RequestSource['headers'];
    const request = await toWebRequest(source([], { method: 'GET', url: '/', headers: doubled }));
    expect(request.headers).toEqual({ origin: 'http://127.0.0.1:1, http://evil.example', cookie: 'a=b' });
  });

  it('has no body for a GET, and defaults a missing method and target the harmless way', async () => {
    const request = await toWebRequest(source([]));
    expect(request).toEqual({ method: 'GET', url: '/', headers: {}, body: null });
  });

  it('keeps header values that are undefined as undefined', async () => {
    const request = await toWebRequest(source([], { headers: { 'x-a': undefined } }));
    expect(request.headers['x-a']).toBeUndefined();
  });
});

describe('sendResponse', () => {
  const headers = { 'content-type': 'text/plain' };

  it('writes the status and headers, and ends a response without a body', async () => {
    const sink = new FakeSink();
    await sendResponse(sink, { status: 302, headers: { location: '/' }, body: null });
    await finished(sink);
    expect([sink.status, sink.headers, sink.bytes.length]).toEqual([302, { location: '/' }, 0]);
  });

  it('writes a string and a buffer in one piece', async () => {
    const text = new FakeSink();
    await sendResponse(text, { status: 200, headers, body: 'héllo' });
    await finished(text);
    expect(text.bytes.toString()).toBe('héllo');

    const buffer = new FakeSink();
    await sendResponse(buffer, { status: 200, headers, body: Buffer.from([1, 2, 3]) });
    await finished(buffer);
    expect([...buffer.bytes]).toEqual([1, 2, 3]);
  });

  describe('a slice of a file', () => {
    const content = Buffer.from(Array.from({ length: 100 }, (_, i) => i));
    const fileWith = (): string => {
      const file = path.join(tempDir(), 'media.bin');
      writeFileSync(file, content);
      return file;
    };

    it.each([
      ['the middle', 10, 19],
      ['the whole file', 0, 99],
      ['one byte', 5, 5],
      ['the last byte', 99, 99],
      ['the first byte', 0, 0],
    ])('streams exactly %s', async (_label, start, end) => {
      const sink = new FakeSink();
      await sendResponse(sink, { status: 206, headers: { 'content-range': `bytes ${start}-${end}/100` }, body: { file: fileWith(), start, end, size: 100 } });
      expect(sink.bytes.equals(content.subarray(start, end + 1))).toBe(true);
      expect(sink.status).toBe(206);
      expect(sink.writableFinished).toBe(true);
    });

    it('drops the connection instead of finishing a response whose file cannot be read', async () => {
      const sink = new FakeSink();
      await expect(sendResponse(sink, { status: 200, headers, body: { file: path.join(tempDir(), 'gone.mp4'), start: 0, end: 9, size: 10 } })).resolves.toBeUndefined();
      expect(sink.destroyed).toBe(true);
      expect(sink.writableFinished).toBe(false);
    });
  });

  describe('a stream of chunks', () => {
    it('flushes the headers before the first chunk and sends every chunk in order', async () => {
      async function* chunks(): AsyncGenerator<string | Buffer> {
        yield 'a';
        yield Buffer.from('b');
        yield 'c';
      }
      const sink = new FakeSink();
      await sendResponse(sink, { status: 200, headers: { 'content-type': 'text/event-stream' }, body: chunks() });
      expect(sink.bytes.toString()).toBe('abc');
      expect(sink.order.slice(0, 3)).toEqual(['writeHead', 'flushHeaders', 'write']);
      expect(sink.writableFinished).toBe(true);
    });

    it('stops iterating when the client goes away', async () => {
      let returned = false;
      const never: AsyncIterable<string> = {
        [Symbol.asyncIterator]: () => ({
          next: () => new Promise<IteratorResult<string>>(() => undefined),
          return: () => {
            returned = true;
            return Promise.resolve({ value: undefined, done: true });
          },
        }),
      };
      const sink = new FakeSink();
      const sending = sendResponse(sink, { status: 200, headers, body: never });
      await settle();
      sink.destroy();
      await sending;
      expect(returned).toBe(true);
    });

    it('drops the connection when the stream fails', async () => {
      async function* failing(): AsyncGenerator<string> {
        yield 'start';
        throw new Error('the source broke');
      }
      const sink = new FakeSink();
      await expect(sendResponse(sink, { status: 200, headers, body: failing() })).resolves.toBeUndefined();
      expect(sink.destroyed).toBe(true);
    });

    it('unsubscribes a run stream from the run when the browser closes the connection', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
      const h = createHarness();
      makeProject(h.root, '20261130-watched');
      const { id, child } = await startRun(h, { command: 'voice', project: '20261130-watched' });
      child.event({ event: 'line', id: 's1.1.1', cached: false });
      await settle();

      const sink = new FakeSink();
      const sending = sendResponse(sink, await h.get(`/api/runs/${id}/events`));
      await settle();
      expect(sink.bytes.toString()).toBe(`data: ${JSON.stringify({ event: 'line', id: 's1.1.1', cached: false })}\n\n`);
      expect(vi.getTimerCount()).toBe(1); // the stream is parked, with its keep-alive timer

      sink.destroy(); // the browser navigated away
      await sending;
      await settle();
      expect(vi.getTimerCount()).toBe(0);

      child.event({ event: 'line', id: 's1.1.2', cached: true }); // nobody is listening any more, and nothing breaks
      await child.exit(0);
      h.app.dispose();
    });

    it('keeps an event stream going through the keep-alive comments until the run ends', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
      const h = createHarness();
      makeProject(h.root, '20261130-watched');
      const { id, child } = await startRun(h, { command: 'voice', project: '20261130-watched' });
      const sink = new FakeSink();
      const sending = sendResponse(sink, await h.get(`/api/runs/${id}/events`));
      await settle();
      await vi.advanceTimersByTimeAsync(15_000);
      expect(sink.bytes.toString()).toBe(': keep-alive\n\n');
      await child.exit(0);
      await sending;
      expect(sink.bytes.toString()).toBe(`: keep-alive\n\ndata: ${JSON.stringify({ event: 'exit', code: 0 })}\n\n`);
      expect(sink.writableFinished).toBe(true);
      h.app.dispose();
    });
  });
});

describe('the package entry', () => {
  it('exports the router, the server starter and the package name', () => {
    expect(web.PACKAGE_NAME).toBe('@ideareel/web');
    expect(typeof web.createWebApp).toBe('function');
    expect(typeof web.startWebServer).toBe('function');
  });
});
