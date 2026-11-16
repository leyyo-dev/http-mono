import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { getEventListeners } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  asl,
  ConflictError,
  correlation,
  ErrorDef,
  errorServices,
  InternalServerError,
  NotFoundError,
  provider,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  DURATION_HEADER_KEY,
  DURATION_KIND_HEADER_KEY,
  HttpClient,
  HttpClientBodyError,
  HttpClientCanceledError,
  HttpClientNetworkError,
  HttpClientResponseTooLargeError,
  HttpClientTimeoutError,
  type HttpClientOptions,
  type HttpClientProvider,
} from '@leyyo/http';
import { droppedStreams } from '../dropped-streams.ts';

/**
 * The behaviour every HTTP client provider must have, against a local server:
 * `httpClientSuite(1, (client) => AxiosProvider.create().client(client).attach())`.
 */

@ErrorDef({ message: 'Order {{orderId}} is locked', fqn: 'leyyo.http.testing.SuiteLockedError' })
class SuiteLockedError extends ConflictError {}

interface Echo {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: string;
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
      // 2 KiB, with its Content-Length.
      response.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      response.end(Buffer.alloc(2048, 1));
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
    case '/api/unavailable':
      json(503, { name: 'ServiceUnavailableError', message: 'Unavailable', params: {} });
      return;
    case '/api/empty':
      response.writeHead(204);
      response.end();
      return;
    case '/api/redirect':
      response.writeHead(302, { Location: redirects.target });
      response.end();
      return;
    default:
      json(500, { name: 'InternalError', message: 'Internal error', params: {} });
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
}

/** Runs the shared tests as file `file` of the provider's tests. */
export function httpClientSuite(
  file: number,
  attach: (options: HttpClientOptions) => HttpClientProvider,
  options: HttpClientSuiteOptions = {},
): void {
  const id = (suite: number, test?: number): string =>
    `[${String(file)}.${String(suite)}${test === undefined ? '' : `.${String(test)}`}]`;
  const server = createServer((request, response) => {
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
    client = new HttpClient({ baseUrl: `${origin}/api` });
  });

  afterAll(async () => {
    provider.$testClear('http-client');
    await close(server);
    await close(other);
  });

  describe(`${id(1)} requests`, () => {
    test(`${id(1, 1)} sends the method, the path below baseUrl and the query`, async () => {
      const res = await client.get<Echo>('/echo', {
        query: { limit: 10, status: ['open', 'closed'], skipped: undefined },
      });
      assert.equal(res.status, 200);
      assert.equal(res.body.method, 'GET');
      assert.equal(res.body.url, '/api/echo?limit=10&status=open&status=closed');
    });

    test(`${id(1, 2)} sends a body as JSON, a string as text and bytes as they are`, async () => {
      const json = await client.post<Echo>('echo', { title: 'one' });
      assert.equal(json.body.body, '{"title":"one"}');
      assert.equal(json.body.headers['content-type'], 'application/json');
      const text = await client.put<Echo>('/echo', 'plain');
      assert.equal(text.body.headers['content-type'], 'text/plain; charset=utf-8');
      const bytes = await client.patch<Echo>('/echo', new Uint8Array([65, 66]));
      assert.equal(bytes.body.body, 'AB');
      assert.equal(bytes.body.headers['content-type'], 'application/octet-stream');
    });

    test(`${id(1, 3)} sends the correlation id of the context and the token`, async () => {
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

  describe(`${id(2)} answers`, () => {
    test(`${id(2, 1)} reads JSON, text and bytes by the content type; empty is undefined`, async () => {
      assert.equal((await client.get('/text')).body, 'plain');
      testMatch.same([...(await client.get<Uint8Array>('/bytes')).body], [1, 2, 3]);
      const empty = await client.get('/empty');
      assert.equal(empty.status, 204);
      assert.equal(empty.body, undefined);
      assert.equal((await client.head('/echo')).body, undefined);
    });

    test(`${id(2, 2)} adds the duration and its kind to the headers`, async () => {
      const res = await client.get('/slow', { durationThreshold: { warnMs: 50, errorMs: 5000 } });
      assert.ok(Number(res.headers[DURATION_HEADER_KEY]) >= 100);
      assert.equal(res.headers[DURATION_KIND_HEADER_KEY], 'warn');
      assert.equal(res.headers['content-type'], 'application/json');
    });

    test(`${id(2, 3)} a body that cannot be read is HttpClientBodyError`, async () => {
      await assert.rejects(client.get('/broken'), HttpClientBodyError);
    });
  });

  describe(`${id(4)} streams`, () => {
    const text = (chunks: readonly Uint8Array[]): string =>
      chunks.map((c) => new TextDecoder().decode(c)).join('');

    test(`${id(4, 1)} gives the body as it comes; the time limit runs until the headers`, async () => {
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

    test(`${id(4, 2)} an error status is thrown like a request's; headers too late time out`, async () => {
      await assert.rejects(client.stream('GET', '/locked'), SuiteLockedError);
      await assert.rejects(
        client.stream('GET', '/slow', { timeoutMs: 30 }),
        HttpClientTimeoutError,
      );
    });

    test(`${id(4, 3)} a connection that breaks while reading is HttpClientNetworkError`, async () => {
      const answer = await client.stream('GET', '/stream-break');
      const read = async (): Promise<void> => {
        for await (const chunk of answer.body) {
          assert.ok(chunk.length > 0);
        }
      };
      await assert.rejects(read(), HttpClientNetworkError);
    });

    test(`${id(4, 4)} breaking off the loop ends the request`, async () => {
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

    test(`${id(4, 5)} a connection that breaks before the body is read never ends the process; reading throws`, async () => {
      const answer = await client.stream('GET', '/stream-break');
      // The break comes 20 ms after the headers, while nobody reads the body.
      await testTool.settle(100);
      const chunks: string[] = [];
      const read = async (): Promise<void> => {
        for await (const chunk of answer.body) {
          chunks.push(new TextDecoder().decode(chunk));
        }
      };
      // It has failed once under load with the body ending cleanly; the message keeps what was
      // read and what the server did, to tell a test timing from a provider that ends a broken
      // body as if it were whole.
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

  describe(`${id(5)} uploads`, () => {
    test(`${id(5, 1)} a body stream goes out as it comes, as octet-stream`, async () => {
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

  describe(`${id(3)} errors`, () => {
    test(`${id(3, 1)} an error status is the class of that status, the body sensitive`, async () => {
      const error: unknown = await testTool.rejectionOf(client.get('/missing'));
      assert.ok(error instanceof NotFoundError);
      const { params, sensitive } = error;
      testMatch.like(params, { method: 'GET', url: `${origin}/api/missing`, status: 404 });
      assert.equal(params['durationKind'], 'expected');
      assert.equal(sensitive['body'], 'no such order');
    });

    test(`${id(3, 2)} a known error of the service is revived; an unknown one is not`, async () => {
      const locked: unknown = await testTool.rejectionOf(client.get('/locked'));
      assert.ok(locked instanceof SuiteLockedError);
      assert.equal(locked.params['orderId'], 7);
      const stranger: unknown = await testTool.rejectionOf(client.get('/unknown'));
      assert.ok(stranger instanceof ConflictError);
      assert.equal(stranger.name, 'ConflictError');
    });

    test(`${id(3, 3)} a timeout is HttpClientTimeoutError`, async () => {
      const error: unknown = await testTool.rejectionOf(client.get('/slow', { timeoutMs: 30 }));
      assert.ok(error instanceof HttpClientTimeoutError);
      testMatch.like(error.params, {
        method: 'GET',
        url: `${origin}/api/slow`,
        timeoutMs: 30,
      });
    });

    test(`${id(3, 4)} a server that cannot be reached is HttpClientNetworkError`, async () => {
      const closed = createServer();
      const address = await listen(closed);
      await close(closed);
      const nowhere = new HttpClient({ baseUrl: address });
      await assert.rejects(nowhere.get('/x'), HttpClientNetworkError);
    });

    test(`${id(3, 5)} a canceled request is HttpClientCanceledError`, async () => {
      const controller = new AbortController();
      const pending = client.get('/slow', { signal: controller.signal });
      setTimeout(() => {
        controller.abort();
      }, 20);
      await assert.rejects(pending, HttpClientCanceledError);
    });

    test(`${id(3, 6)} the services of the answer stay with the revived error`, async () => {
      const locked: unknown = await testTool.rejectionOf(client.get('/locked'));
      testMatch.same(errorServices.find(locked as SuiteLockedError), [
        'stock-service',
        'order-service',
      ]);
    });

    test(`${id(3, 7)} a signal shared by many requests keeps no listener of a finished one`, async () => {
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

  describe(`${id(7)} limits`, () => {
    test(`${id(7, 1)} a body over maxResponseBytes is HttpClientResponseTooLargeError; one within it is read`, async () => {
      const bytes = await client.get('/large', { maxResponseBytes: 2048 });
      assert.equal((bytes.body as Uint8Array).byteLength, 2048);
      const failed = await testTool.rejectionOf(() =>
        client.get('/large', { maxResponseBytes: 1024 }),
      );
      assert.ok(failed instanceof HttpClientResponseTooLargeError);
      testMatch.like(failed.params, {
        method: 'GET',
        url: `${origin}/api/large`,
        limitBytes: 1024,
      });
    });

    test(`${id(7, 2)} a body without a Content-Length and without an end is cut at the limit`, async () => {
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

    test(`${id(7, 3)} the body of an error status of a stream is read within the time limit`, async () => {
      const started = performance.now();
      await assert.rejects(
        client.stream('GET', '/error-endless', { timeoutMs: 100 }),
        InternalServerError,
      );
      assert.ok(performance.now() - started < 1000);
    });

    test(`${id(7, 4)} timeoutMs limits a request as a whole: a body that drips past it is HttpClientTimeoutError`, async () => {
      const started = performance.now();
      const failed = await testTool.rejectionOf(() => client.get('/drip', { timeoutMs: 200 }));
      assert.ok(failed instanceof HttpClientTimeoutError);
      testMatch.like(failed.params, { method: 'GET', url: `${origin}/api/drip`, timeoutMs: 200 });
      assert.ok(performance.now() - started < 1000);
    });

    test(`${id(7, 5)} a stream silent for streamIdleTimeoutMs is HttpClientTimeoutError and ends the request`, async () => {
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
        url: `${origin}/api/stream-silent`,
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

  describe(`${id(6)} redirects`, () => {
    test(`${id(6, 1)} a redirect is the answer, never followed to another host`, async () => {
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

  describe(`${id(8)} failures nobody waits for`, () => {
    test(`${id(8, 1)} a stream canceled before its body is read never ends the process; reading throws HttpClientCanceledError`, async () => {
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

    test(`${id(8, 2)} an upload that stalls before the headers is HttpClientTimeoutError within timeoutMs`, async () => {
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

    test(`${id(8, 3)} an upload whose source fails is HttpClientNetworkError and never ends the process`, async () => {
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

    test(`${id(8, 4)} a signal shared by retried requests keeps no listener of a finished one`, async () => {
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

    test(`${id(8, 5)} a stream dropped unread ends its request once it is collected; one read to its end is no longer watched`, async () => {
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
}
