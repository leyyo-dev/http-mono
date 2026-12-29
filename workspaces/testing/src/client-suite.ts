import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { getEventListeners } from 'node:events';
import type { AddressInfo } from 'node:net';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterAll, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  ConflictError,
  asl,
  BadRequestError,
  correlation,
  errorServices,
  InternalServerError,
  NotFoundError,
  provider,
  UnauthorizedError,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  DURATION_HEADER_KEY,
  DURATION_KIND_HEADER_KEY,
  HttpClient,
  HttpClientAddressRefusedError,
  HttpClientBodyError,
  HttpClientCanceledError,
  HttpClientNetworkError,
  HttpClientResponseTooLargeError,
  HttpClientTimeoutError,
  HttpClientUpstreamError,
  type HttpClientOptions,
  type HttpClientProvider,
} from '@leyyo/http';
import { droppedStreams } from '@leyyo/http/testing';
import { SuiteLockedError } from './suite-locked.error.ts';

/**
 * The behaviour every HTTP client provider must have, against a local server:
 * `httpClientSuite(1, (client) => AxiosProvider.create().client(client).attach())`.
 */

interface Echo {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: string;
}

/** Collects the garbage of the process, whatever flags it was started with. */
function collectGarbage(): void {
  setFlagsFromString('--expose-gc');
  (runInNewContext('gc') as () => void)();
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Whether the endless stream of the suite was closed after its reader broke off. */
const streams: { isClosed: boolean; breaks: string[] } = { isClosed: false, breaks: [] };

/** Where the redirect endpoint sends the client, and how many requests reached that other host. */
const redirects = { target: '', hits: 0 };

/** Whether the endless large answer of the suite was closed after the client stopped reading it. */
const larges = { isClosed: false };

/** How many requests the pay endpoint got whole: those a service would have carried out. */
const payments = { count: 0 };

/** How many requests reached the server of the suite. */
const arrivals = { count: 0 };

/** Whether the silent stream of the suite was closed after the client gave up on it. */
const silents = { isClosed: false };

/** What the upload endpoint saw: whether its first chunk came before the client made the next. */
const uploads = { isSecondMade: false, wasFirstEarly: false };

async function answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const path = (request.url ?? '/').split('?')[0] ?? '/';
  const json = (status: number, value: unknown): void => {
    response.writeHead(status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(value));
  };
  switch (path) {
    case '/api/echo': {
      const echo: Echo = {
        method: request.method ?? '',
        url: request.url ?? '',
        headers: request.headers,
        body: await readBody(request),
      };
      json(200, echo);
      return;
    }
    case '/api/slow':
      await testTool.settle(150);
      json(200, { isSlow: true });
      return;
    case '/api/missing':
      response.writeHead(404, { 'Content-Type': 'text/plain' });
      response.end('no such order');
      return;
    case '/api/locked':
      json(409, {
        ...new SuiteLockedError({ orderId: 7 }).toPublicJSON(),
        time: Date.now(),
        services: ['stock-service', 'order-service'],
      });
      return;
    case '/api/unknown':
      json(409, { name: 'StrangerError', message: 'a stranger', params: {} });
      return;
    case '/api/bytes':
      response.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      response.end(Buffer.from([1, 2, 3]));
      return;
    case '/api/text':
      response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('plain');
      return;
    case '/api/broken':
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end('{"a":');
      return;
    case '/api/stream':
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.write('a');
      await testTool.settle(100);
      response.end('b');
      return;
    case '/api/stream-break':
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.write('a');
      await testTool.settle(20);
      streams.breaks.push(response.socket === null ? 'no-socket' : 'destroyed');
      response.socket?.destroy();
      return;
    case '/api/stream-endless': {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const timer = setInterval(() => {
        response.write('x');
      }, 10);
      response.on('close', () => {
        clearInterval(timer);
        streams.isClosed = true;
      });
      return;
    }
    case '/api/upload': {
      let text = '';
      let isFirst = true;
      for await (const chunk of request) {
        if (isFirst) {
          uploads.wasFirstEarly = !uploads.isSecondMade;
          isFirst = false;
        }
        text += (chunk as Buffer).toString('utf8');
      }
      json(200, { text, contentType: request.headers['content-type'] });
      return;
    }
    case '/api/large':
      // 2 KiB, with its Content-Length; a HEAD gets the Content-Length without the body.
      response.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': 2048,
      });
      response.end(request.method === 'HEAD' ? undefined : Buffer.alloc(2048, 1));
      return;
    case '/api/large-endless': {
      // Chunks without a Content-Length, without an end.
      response.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      const chunk = Buffer.alloc(16 * 1024, 1);
      const timer = setInterval(() => {
        response.write(chunk);
      }, 1);
      response.on('close', () => {
        clearInterval(timer);
        larges.isClosed = true;
      });
      return;
    }
    case '/api/error-endless': {
      // An error status, then a body that never ends.
      response.writeHead(500, { 'Content-Type': 'application/json' });
      response.write('{"name":');
      const timer = setInterval(() => {
        response.write(' ');
      }, 10);
      response.on('close', () => {
        clearInterval(timer);
      });
      return;
    }
    case '/api/drip': {
      // Headers at once, then a byte every 20 ms; the body ends only after 1.5 seconds.
      response.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      const timer = setInterval(() => {
        response.write(Buffer.from([1]));
      }, 20);
      const ender = setTimeout(() => {
        clearInterval(timer);
        response.end();
      }, 1500);
      response.on('close', () => {
        clearInterval(timer);
        clearTimeout(ender);
      });
      return;
    }
    case '/api/stream-silent':
      // One chunk, then nothing, as a half-open connection looks to the client.
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.write('a');
      response.on('close', () => {
        silents.isClosed = true;
      });
      return;
    case '/api/unauthorized':
      json(401, { name: 'UnauthorizedError', message: 'token expired', params: {} });
      return;
    case '/api/unavailable':
      json(503, { name: 'ServiceUnavailableError', message: 'Unavailable', params: {} });
      return;
    case '/api/empty':
      response.writeHead(204);
      response.end();
      return;
    case '/api/pay':
      await readBody(request);
      payments.count++;
      json(200, {});
      return;
    case '/api/login':
      response.writeHead(204, { 'Set-Cookie': 'SESSION=first-user; Path=/' });
      response.end();
      return;
    case '/api/redirect':
      response.writeHead(302, { Location: redirects.target });
      response.end();
      return;
    default:
      json(500, { name: 'leyyo.core.InternalError', message: 'Internal error', params: {} });
  }
}

function listen(server: Server): Promise<string> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${String((server.address() as AddressInfo).port)}`);
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.closeAllConnections();
    server.close(() => {
      resolve();
    });
  });
}

/** What a provider can do that the suite checks. */
export interface HttpClientSuiteOptions {
  /** Whether a body stream goes out as it comes; `false` for a library that reads it whole first. */
  readonly streamsUploads?: boolean;
  /**
   * Whether the provider enforces `addressGuard` (`supportsAddressGuard`); `false` for a library
   * that gives no lookup, whose guarded requests must be refused.
   */
  readonly guardsAddresses?: boolean;
}

/** Runs the shared tests (`_file`, the number of the test file, is kept for the callers). */
export function httpClientSuite(
  _file: number,
  attach: (options: HttpClientOptions) => HttpClientProvider,
  options: HttpClientSuiteOptions = {},
): void {
  const server = createServer((request, response) => {
    arrivals.count++;
    // A request the client gave up on (an upload it broke off) fails its read here; its answer
    // is cut, never an unhandled rejection.
    answer(request, response).catch(() => {
      response.destroy();
    });
  });
  // Another host: a redirect to it must never be followed.
  const other = createServer((_request, response) => {
    redirects.hits++;
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end('{}');
  });
  let origin = '';
  let client: HttpClient;

  beforeAll(async () => {
    origin = await listen(server);
    redirects.target = `${await listen(other)}/steal`;
    attach({ timeoutMs: 1000 });
    // A service of the same system: its errors are revived, the context goes with every request.
    client = new HttpClient({ baseUrl: `${origin}/api`, audience: 'internal' });
  });

  afterAll(async () => {
    provider.$testClear('http-client');
    await close(server);
    await close(other);
  });

  describe(`requests`, () => {
    test(`[http-t40] sends the method, the path below baseUrl and the query`, async () => {
      const res = await client.get<Echo>('/echo', {
        query: { limit: 10, status: ['open', 'closed'], skipped: undefined },
      });
      assert.equal(res.status, 200);
      assert.equal(res.body.method, 'GET');
      assert.equal(res.body.url, '/api/echo?limit=10&status=open&status=closed');
    });

    test(`[http-t41] sends a body as JSON, a string as text and bytes as they are`, async () => {
      const json = await client.post<Echo>('echo', { title: 'one' });
      assert.equal(json.body.body, '{"title":"one"}');
      assert.equal(json.body.headers['content-type'], 'application/json');
      const text = await client.put<Echo>('/echo', 'plain');
      assert.equal(text.body.headers['content-type'], 'text/plain; charset=utf-8');
      const bytes = await client.patch<Echo>('/echo', new Uint8Array([65, 66]));
      assert.equal(bytes.body.body, 'AB');
      assert.equal(bytes.body.headers['content-type'], 'application/octet-stream');
    });

    test(`[http-t42] sends the correlation id of the context and the token`, async () => {
      const withToken = new HttpClient({
        baseUrl: `${origin}/api`,
        tokenProvider: () => Promise.resolve('secret'),
      });
      // The configured name (`Correlation-Id` unless renamed); the echo server lowercases it.
      const correlationName = correlation.header?.toLowerCase() ?? 'correlation-id';
      await asl.run('test', async () => {
        const res = await withToken.delete<Echo>('/echo');
        assert.equal(res.body.headers[correlationName], asl.correlationId);
        assert.equal(res.body.headers['authorization'], 'Bearer secret');
        const bare = await withToken.get<Echo>('/echo', { shouldSendToken: false });
        assert.equal(bare.body.headers['authorization'], undefined);
      });
      const quiet = new HttpClient({ baseUrl: `${origin}/api`, shouldSendCorrelationId: false });
      await asl.run('test', async () => {
        const res = await quiet.get<Echo>('/echo');
        assert.equal(res.body.headers[correlationName], undefined);
      });
    });
  });

  describe(`answers`, () => {
    test(`[http-t362] a cookie of an answer never goes out with a later request`, async () => {
      const another = new HttpClient({ baseUrl: `${origin}/api` });
      await client.post('/login');
      const later = await client.get<Echo>('/echo');
      assert.equal(later.body.headers['cookie'], undefined);
      const own = await another.get<Echo>('/echo', { headers: { Cookie: 'SESSION=second-user' } });
      assert.equal(own.body.headers['cookie'], 'SESSION=second-user');
    });

    test(`[http-t43] reads JSON, text and bytes by the content type; empty is undefined`, async () => {
      assert.equal((await client.get('/text')).body, 'plain');
      testMatch.same([...(await client.get<Uint8Array>('/bytes')).body], [1, 2, 3]);
      const empty = await client.get('/empty');
      assert.equal(empty.status, 204);
      assert.equal(empty.body, undefined);
      assert.equal((await client.head('/echo')).body, undefined);
    });

    test(`[http-t44] adds the duration and its kind to the headers`, async () => {
      const res = await client.get('/slow', { durationLimits: { warnMs: 50, errorMs: 5000 } });
      assert.ok(Number(res.headers[DURATION_HEADER_KEY]) >= 100);
      assert.equal(res.headers[DURATION_KIND_HEADER_KEY], 'warn');
      assert.equal(res.headers['content-type'], 'application/json');
    });

    test(`[http-t45] a body that cannot be read is HttpClientBodyError`, async () => {
      await assert.rejects(client.get('/broken'), HttpClientBodyError);
    });
  });

  describe(`streams`, () => {
    const text = (chunks: readonly Uint8Array[]): string =>
      chunks.map((c) => new TextDecoder().decode(c)).join('');

    test(`[http-t46] gives the body as it comes; the time limit runs until the headers`, async () => {
      const started = performance.now();
      const answer = await client.stream('GET', '/stream', { timeoutMs: 50 });
      assert.equal(answer.status, 200);
      assert.equal(answer.headers['content-type'], 'text/event-stream');
      const chunks: Uint8Array[] = [];
      let firstAt = 0;
      for await (const chunk of answer.body) {
        firstAt ||= performance.now() - started;
        chunks.push(chunk);
      }
      assert.equal(text(chunks), 'ab');
      assert.ok(firstAt < 90);
    });

    test(`[http-t47] an error status is thrown like a request's; headers too late time out`, async () => {
      await assert.rejects(client.stream('GET', '/locked'), SuiteLockedError);
      await assert.rejects(
        client.stream('GET', '/slow', { timeoutMs: 30 }),
        HttpClientTimeoutError,
      );
    });

    test(`[http-t48] a connection that breaks while reading is HttpClientNetworkError`, async () => {
      const answer = await client.stream('GET', '/stream-break');
      const read = async (): Promise<void> => {
        for await (const chunk of answer.body) {
          assert.ok(chunk.length > 0);
        }
      };
      await assert.rejects(read(), HttpClientNetworkError);
    });

    test(`[http-t328] a connection that breaks before the body is read never ends the process; the read throws`, async () => {
      const crashes: unknown[] = [];
      const onCrash = (e: unknown): void => {
        crashes.push(e);
      };
      process.on('uncaughtException', onCrash);
      process.on('unhandledRejection', onCrash);
      try {
        const answer = await client.stream('GET', '/stream-break');
        // The server breaks the connection while nothing reads the body.
        await testTool.settle(80);
        const read = async (): Promise<void> => {
          for await (const chunk of answer.body) {
            assert.ok(chunk.length > 0);
          }
        };
        await assert.rejects(read(), HttpClientNetworkError);
        await testTool.settle(10);
        assert.equal(crashes.length, 0);
      } finally {
        process.off('uncaughtException', onCrash);
        process.off('unhandledRejection', onCrash);
      }
    });

    test(`[http-t397] a body read late is whole, also when the garbage was collected before`, async () => {
      const answer = await client.stream('GET', '/stream');
      for (let round = 0; round < 3; round++) {
        collectGarbage();
        await testTool.settle(10);
      }
      const chunks: Uint8Array[] = [];
      for await (const chunk of answer.body) {
        chunks.push(chunk);
      }
      assert.equal(text(chunks), 'ab');
    });

    test(`[http-t49] breaking off the loop ends the request`, async () => {
      streams.isClosed = false;
      const answer = await client.stream('GET', '/stream-endless');
      for await (const chunk of answer.body) {
        assert.ok(chunk.length > 0);
        break;
      }
      await vi.waitFor(
        () => {
          assert.equal(streams.isClosed, true);
        },
        { timeout: 1000 },
      );
    });

    test(`[http-t50] a connection that breaks before the body is read never ends the process; reading throws`, async () => {
      const answer = await client.stream('GET', '/stream-break');
      // The break comes 20 ms after the headers, while nobody reads the body.
      await testTool.settle(100);
      const chunks: string[] = [];
      const read = async (): Promise<void> => {
        for await (const chunk of answer.body) {
          chunks.push(new TextDecoder().decode(chunk));
        }
      };
      // The message keeps what was read and what the server did, to tell a test timing from a
      // provider that ends a broken body as if it were whole (http-t397 has one such cause).
      const failed: unknown = await read().then(
        () => undefined,
        (e: unknown) => e,
      );
      assert.ok(
        failed instanceof HttpClientNetworkError,
        JSON.stringify({ failed: String(failed), read: chunks, breaks: streams.breaks }),
      );
    });
  });

  describe(`uploads`, () => {
    test(`[http-t51] a body stream goes out as it comes, as octet-stream`, async () => {
      uploads.isSecondMade = false;
      uploads.wasFirstEarly = false;
      async function* body(): AsyncGenerator<Uint8Array> {
        yield new TextEncoder().encode('a');
        await testTool.settle(80);
        uploads.isSecondMade = true;
        yield new TextEncoder().encode('b');
      }
      const answer = await client.post<{ text: string; contentType: string }>('/upload', body());
      testMatch.same(answer.body, { text: 'ab', contentType: 'application/octet-stream' });
      assert.equal(uploads.wasFirstEarly, options.streamsUploads ?? true);
    });
  });

  describe(`errors`, () => {
    test(`[http-t52] an error status is the class of that status, the body sensitive`, async () => {
      const error: unknown = await testTool.rejectionOf(client.get('/missing'));
      assert.ok(error instanceof NotFoundError);
      const { params, sensitive } = error;
      testMatch.like(params, {
        method: 'GET',
        status: 404,
        $internal: { url: `${origin}/api/missing`, durationKind: 'expected' },
      });
      assert.equal(sensitive['body'], 'no such order');
    });

    test(`[http-t53] a known error of the service is revived; an unknown one is not`, async () => {
      const locked: unknown = await testTool.rejectionOf(client.get('/locked'));
      assert.ok(locked instanceof SuiteLockedError);
      assert.equal(locked.params['orderId'], 7);
      const stranger: unknown = await testTool.rejectionOf(client.get('/unknown'));
      assert.ok(stranger instanceof ConflictError);
      assert.equal(stranger.name, 'ConflictError');
    });

    test(`[http-t54] a timeout is HttpClientTimeoutError`, async () => {
      const error: unknown = await testTool.rejectionOf(client.get('/slow', { timeoutMs: 30 }));
      assert.ok(error instanceof HttpClientTimeoutError);
      testMatch.like(error.params, {
        method: 'GET',
        $internal: { url: `${origin}/api/slow` },
        timeoutMs: 30,
      });
    });

    test(`[http-t55] a server that cannot be reached is HttpClientNetworkError`, async () => {
      const closed = createServer();
      const address = await listen(closed);
      await close(closed);
      const nowhere = new HttpClient({ baseUrl: address });
      await assert.rejects(nowhere.get('/x'), HttpClientNetworkError);
    });

    test(`[http-t56] a canceled request is HttpClientCanceledError`, async () => {
      const controller = new AbortController();
      const pending = client.get('/slow', { signal: controller.signal });
      setTimeout(() => {
        controller.abort();
      }, 20);
      await assert.rejects(pending, HttpClientCanceledError);
    });

    test(`[http-t363] a request whose signal aborted before is HttpClientCanceledError and never sent`, async () => {
      const signal = AbortSignal.abort();
      const before = arrivals.count;
      const text = (): AsyncIterable<Uint8Array> =>
        ReadableStream.from([new TextEncoder().encode('a')]);
      for (const send of [
        () => client.post('/pay', { amount: 1 }, { signal }),
        () => client.post('/pay', text(), { signal }),
        () => client.stream('POST', '/pay', { body: { amount: 1 }, signal }),
      ]) {
        const failed = await testTool.rejectionOf(send);
        assert.ok(failed instanceof HttpClientCanceledError, String(failed));
      }
      await testTool.settle(100);
      assert.equal(arrivals.count, before);
    });

    test(`[http-t364] an upload canceled or out of time while its source is read is never completed`, async () => {
      async function* slow(): AsyncGenerator<Uint8Array> {
        for (let index = 0; index < 4; index++) {
          yield new TextEncoder().encode('a');
          await testTool.settle(50);
        }
      }
      payments.count = 0;
      for (const isStream of [false, true]) {
        const send = (given: { signal?: AbortSignal; timeoutMs?: number }): Promise<unknown> =>
          isStream
            ? client.stream('POST', '/pay', { body: slow(), ...given })
            : client.post('/pay', slow(), given);
        const started = performance.now();
        const canceled = await testTool.rejectionOf(send({ signal: AbortSignal.timeout(80) }));
        assert.ok(canceled instanceof HttpClientCanceledError, String(canceled));
        const late = await testTool.rejectionOf(send({ timeoutMs: 80 }));
        assert.ok(late instanceof HttpClientTimeoutError, String(late));
        assert.ok(performance.now() - started < 350, 'waited for the source');
      }
      await testTool.settle(300);
      assert.equal(payments.count, 0);
    });

    test(`[http-t57] the services of the answer stay with the revived error`, async () => {
      const locked: unknown = await testTool.rejectionOf(client.get('/locked'));
      testMatch.same(errorServices.find(locked as SuiteLockedError), [
        'stock-service',
        'order-service',
      ]);
    });

    test(`[http-t58] a signal shared by many requests keeps no listener of a finished one`, async () => {
      const controller = new AbortController();
      const before = getEventListeners(controller.signal, 'abort').length;
      for (let index = 0; index < 3; index++) {
        await client.get('/echo', { signal: controller.signal });
        await client.stream('GET', '/stream', { signal: controller.signal }).then(async (r) => {
          for await (const chunk of r.body) {
            assert.ok(chunk.length > 0);
          }
        });
      }
      assert.equal(getEventListeners(controller.signal, 'abort').length, before);
    });
  });

  describe(`limits`, () => {
    test(`[http-t59] a body over maxResponseBytes is HttpClientResponseTooLargeError; one within it is read`, async () => {
      const bytes = await client.get('/large', { maxResponseBytes: 2048 });
      assert.equal((bytes.body as Uint8Array).byteLength, 2048);
      const failed = await testTool.rejectionOf(() =>
        client.get('/large', { maxResponseBytes: 1024 }),
      );
      assert.ok(failed instanceof HttpClientResponseTooLargeError);
      testMatch.like(failed.params, {
        method: 'GET',
        $internal: { url: `${origin}/api/large` },
        limitBytes: 1024,
      });
    });

    test(`[http-t334] a HEAD whose Content-Length is over maxResponseBytes is read: it has no body`, async () => {
      const res = await client.head('/large', { maxResponseBytes: 1024 });
      assert.equal(res.status, 200);
      assert.equal(res.body, undefined);
      assert.equal(res.headers['content-length'], '2048');
    });

    test(`[http-t60] a body without a Content-Length and without an end is cut at the limit`, async () => {
      larges.isClosed = false;
      const limited = new HttpClient({ baseUrl: `${origin}/api`, maxResponseBytes: 64 * 1024 });
      await assert.rejects(
        limited.get('/large-endless', { timeoutMs: 5000 }),
        HttpClientResponseTooLargeError,
      );
      await vi.waitFor(
        () => {
          assert.equal(larges.isClosed, true);
        },
        { timeout: 1000 },
      );
    });

    test(`[http-t61] the body of an error status of a stream is read within the time limit`, async () => {
      const started = performance.now();
      await assert.rejects(
        client.stream('GET', '/error-endless', { timeoutMs: 100 }),
        InternalServerError,
      );
      assert.ok(performance.now() - started < 1000);
    });

    test(`[http-t62] timeoutMs limits a request as a whole: a body that drips past it is HttpClientTimeoutError`, async () => {
      const started = performance.now();
      const failed = await testTool.rejectionOf(() => client.get('/drip', { timeoutMs: 200 }));
      assert.ok(failed instanceof HttpClientTimeoutError);
      testMatch.like(failed.params, {
        method: 'GET',
        timeoutMs: 200,
        $internal: { url: `${origin}/api/drip` },
      });
      assert.ok(performance.now() - started < 1000);
    });

    test(`[http-t63] a stream silent for streamIdleTimeoutMs is HttpClientTimeoutError and ends the request`, async () => {
      silents.isClosed = false;
      const answer = await client.stream('GET', '/stream-silent', { streamIdleTimeoutMs: 100 });
      const chunks: Uint8Array[] = [];
      const failed = await testTool.rejectionOf(async () => {
        for await (const chunk of answer.body) {
          chunks.push(chunk);
        }
      });
      assert.ok(failed instanceof HttpClientTimeoutError);
      testMatch.like(failed.params, {
        method: 'GET',
        $internal: { url: `${origin}/api/stream-silent` },
        timeoutMs: 100,
      });
      assert.ok(chunks.length > 0);
      await vi.waitFor(
        () => {
          assert.equal(silents.isClosed, true);
        },
        { timeout: 1000 },
      );
    });
  });

  describe(`redirects`, () => {
    test(`[http-t64] a redirect is the answer, never followed to another host`, async () => {
      redirects.hits = 0;
      const withToken = new HttpClient({
        baseUrl: `${origin}/api`,
        tokenProvider: () => 'secret',
      });
      await asl.run('test', async () => {
        const res = await withToken.get('/redirect');
        assert.equal(res.status, 302);
        assert.equal(res.headers['location'], redirects.target);
        const posted = await withToken.post('/redirect', { a: 1 });
        assert.equal(posted.status, 302);
        const streamed = await withToken.stream('GET', '/redirect');
        assert.equal(streamed.status, 302);
        for await (const chunk of streamed.body) {
          assert.notEqual(chunk, undefined);
        }
      });
      assert.equal(redirects.hits, 0);
    });
  });

  describe(`address guard`, () => {
    const guarded = (baseUrl: string, allowHosts?: readonly string[]): HttpClient =>
      new HttpClient({
        baseUrl,
        addressGuard: allowHosts === undefined ? true : { allowHosts },
        retry: { times: 2 },
      });
    const otherOf = (host: string): string => redirects.target.replace('127.0.0.1', host);

    if (options.guardsAddresses ?? true) {
      test(`[http-t267] a guarded request to a loopback IP or a host resolving to one is refused before anything is sent`, async () => {
        redirects.hits = 0;
        for (const url of [otherOf('127.0.0.1'), otherOf('localhost')]) {
          const host = new URL(url).hostname;
          const client = guarded(url);
          for (const work of [() => client.get(''), () => client.stream('GET', '')]) {
            const error = await testTool.rejectionOf(work);
            assert.ok(error instanceof HttpClientAddressRefusedError, `${url}: ${String(error)}`);
            assert.equal(error.params['host'], host);
            assert.match(String(error.params['address']), /^(127\.0\.0\.1|::1)$/);
          }
        }
        assert.equal(redirects.hits, 0);
      });

      test(`[http-t268] allowHosts lets a host through, and a client without the guard is not checked`, async () => {
        redirects.hits = 0;
        const allowed = await guarded(redirects.target, ['127.0.0.1']).get('');
        assert.equal(allowed.status, 200);
        const open = await new HttpClient({ baseUrl: redirects.target }).get('');
        assert.equal(open.status, 200);
        assert.equal(redirects.hits, 2);
      });

      test(`[http-t284] a guarded request never takes a kept-alive socket an unguarded one opened to its host`, async () => {
        redirects.hits = 0;
        const url = otherOf('localhost');
        // The unguarded request leaves a kept-alive socket to localhost in its pool.
        const open = await new HttpClient({ baseUrl: url }).get('');
        assert.equal(open.status, 200);
        const client = guarded(url);
        for (const work of [() => client.get(''), () => client.stream('GET', '')]) {
          const error = await testTool.rejectionOf(work);
          assert.ok(error instanceof HttpClientAddressRefusedError, String(error));
        }
        assert.equal(redirects.hits, 1);
      });
    } else {
      test(`[http-t269] a provider that cannot guard addresses refuses a guarded request with a developer error`, async () => {
        redirects.hits = 0;
        const client = guarded(redirects.target);
        for (const work of [() => client.get(''), () => client.stream('GET', '')]) {
          const code = await testTool.rejectionCodeOf(work);
          assert.equal(code, 'leyyo.http.client.address-guard-unsupported');
        }
        assert.equal(redirects.hits, 0);
      });
    }
  });

  describe(`failures nobody waits for`, () => {
    test(`[http-t65] a stream canceled before its body is read never ends the process; reading throws HttpClientCanceledError`, async () => {
      const controller = new AbortController();
      const answer = await client.stream('GET', '/stream-endless', { signal: controller.signal });
      controller.abort();
      // The library fails the body now, while nobody reads it.
      await testTool.settle(100);
      const failed = await testTool.rejectionOf(async () => {
        for await (const chunk of answer.body) {
          assert.ok(chunk.length > 0);
        }
      });
      assert.ok(failed instanceof HttpClientCanceledError, String(failed));
    });

    test(`[http-t66] an upload that stalls before the headers is HttpClientTimeoutError within timeoutMs`, async () => {
      const stalled = (): AsyncIterable<Uint8Array> => ({
        [Symbol.asyncIterator]: () => ({
          next: () => new Promise<IteratorResult<Uint8Array>>(() => undefined),
        }),
      });
      for (const send of [
        () => client.post('/upload', stalled(), { timeoutMs: 100 }),
        () => client.stream('POST', '/upload', { body: stalled(), timeoutMs: 100 }),
      ]) {
        const started = performance.now();
        const failed = await testTool.rejectionOf(send);
        assert.ok(failed instanceof HttpClientTimeoutError, String(failed));
        assert.ok(performance.now() - started < 1000);
      }
    });

    test(`[http-t67] an upload whose source fails is HttpClientNetworkError and never ends the process`, async () => {
      async function* failing(): AsyncGenerator<Uint8Array> {
        yield new TextEncoder().encode('a');
        await testTool.settle(20);
        throw new TypeError('source broke');
      }
      const failed = await testTool.rejectionOf(() => client.post('/upload', failing()));
      assert.ok(failed instanceof HttpClientNetworkError, String(failed));
      const streamed = await testTool.rejectionOf(() =>
        client.stream('POST', '/upload', { body: failing() }),
      );
      assert.ok(streamed instanceof HttpClientNetworkError, String(streamed));
    });

    test(`[http-t68] a signal shared by retried requests keeps no listener of a finished one`, async () => {
      const controller = new AbortController();
      const before = getEventListeners(controller.signal, 'abort').length;
      for (let index = 0; index < 3; index++) {
        await assert.rejects(
          client.get('/unavailable', {
            signal: controller.signal,
            retry: { times: 2, delayMs: 1, jitter: 'none' },
          }),
        );
      }
      assert.equal(getEventListeners(controller.signal, 'abort').length, before);
    });

    test(`[http-t69] a stream dropped unread ends its request once it is collected; one read to its end is no longer watched`, async () => {
      silents.isClosed = false;
      const answer = await client.stream('GET', '/stream-silent');
      assert.equal(answer.status, 200);
      // What the collection of the dropped body does, at once: the V8 collector has no set time.
      assert.equal(droppedStreams.$testCollect(answer.body), true);
      await vi.waitFor(
        () => {
          assert.equal(silents.isClosed, true);
        },
        { timeout: 1000 },
      );
      const read = await client.stream('GET', '/stream');
      for await (const chunk of read.body) {
        assert.ok(chunk.length > 0);
      }
      assert.equal(droppedStreams.$testCollect(read.body), false);
    });
  });

  describe(`requests a caller can shape`, () => {
    test(`[http-t301] a header value with CR, LF or past Latin-1, or a name that is not a token, is BadRequestError with every provider; nothing reaches the server`, async () => {
      const before = arrivals.count;
      for (const headers of [
        { 'X-Name': 'a\r\nInjected: 1' },
        { 'X-Name': 'Zoë 😀' },
        { 'X Name': '1' },
      ]) {
        await assert.rejects(client.get('/echo', { headers }), BadRequestError);
        await assert.rejects(client.stream('GET', '/echo', { headers }), BadRequestError);
      }
      assert.equal(arrivals.count, before);
      const latin = await client.get<Echo>('/echo', { headers: { 'X-Name': 'café' } });
      // Node.js reads header bytes as Latin-1.
      assert.equal(latin.body.headers['x-name'], 'café');
    });

    test(`[http-t302] a bad header value sent three times leaves the circuit closed and nothing reaches the server`, async () => {
      const guarded = new HttpClient({
        baseUrl: `${origin}/api`,
        name: 'suite-bad-header',
        retry: { times: 2, delayMs: 1 },
        circuit: { windowSize: 3, minimumCalls: 3, failureRate: 0.5, openMs: 30_000 },
      });
      const before = arrivals.count;
      for (let i = 0; i < 3; i++) {
        await assert.rejects(
          guarded.get('/echo', { headers: { 'X-User': 'a\r\nb: 1' } }),
          BadRequestError,
        );
      }
      assert.equal(arrivals.count, before);
      assert.equal((await guarded.get('/echo')).status, 200);
    });

    test(`[http-t303] a path that would leave baseUrl is BadRequestError with every provider; nothing reaches the server`, async () => {
      const before = arrivals.count;
      for (const path of ['/echo/../../steal', '/echo/%2e%2e/%2e%2e/steal', '/echo?role=admin']) {
        await assert.rejects(client.get(path), BadRequestError, path);
      }
      assert.equal(arrivals.count, before);
      // An encoded value is one segment below baseUrl: it reaches the server (no route there).
      const reached = await testTool.rejectionOf(() =>
        client.get(`/echo/${encodeURIComponent('x?role=admin')}`),
      );
      assert.equal(reached instanceof BadRequestError, false);
      assert.equal(arrivals.count, before + 1);
    });

    test(`[http-t304] an external client sends none of the context; an internal one sends it`, async () => {
      const correlationName = correlation.header?.toLowerCase() ?? 'correlation-id';
      const vendor = new HttpClient({ baseUrl: `${origin}/api` });
      await asl.run('test', async () => {
        const external = await vendor.get<Echo>('/echo');
        const internal = await client.get<Echo>('/echo');
        for (const name of [correlationName, 'request-timeout', 'via']) {
          assert.equal(external.body.headers[name], undefined, name);
          assert.notEqual(internal.body.headers[name], undefined, name);
        }
      });
    });

    test(`[http-t305] an external client revives no error of the remote, and a 401 is HttpClientUpstreamError`, async () => {
      const vendor = new HttpClient({ baseUrl: `${origin}/api` });
      const locked = await testTool.rejectionOf(() => vendor.get('/locked'));
      assert.ok(locked instanceof ConflictError);
      assert.equal(locked instanceof SuiteLockedError, false);
      const refused = await testTool.rejectionOf(() => vendor.get('/unauthorized'));
      assert.ok(refused instanceof HttpClientUpstreamError, String(refused));
      assert.equal(refused.params['status'], 401);
      await assert.rejects(client.get('/unauthorized'), UnauthorizedError);
    });
  });
}
