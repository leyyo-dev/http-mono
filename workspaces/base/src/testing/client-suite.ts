import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
import { testTool } from '@leyyo/core/testing';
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
const streams = { isClosed: false };

/** Where the redirect endpoint sends the client, and how many requests reached that other host. */
const redirects = { target: '', hits: 0 };

/** Whether the endless large answer of the suite was closed after the client stopped reading it. */
const larges = { isClosed: false };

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
    void answer(request, response);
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
    it(`${id(1, 1)} sends the method, the path below baseUrl and the query`, async () => {
      const res = await client.get<Echo>('/echo', {
        query: { limit: 10, status: ['open', 'closed'], skipped: undefined },
      });
      expect(res.status).toBe(200);
      expect(res.body.method).toBe('GET');
      expect(res.body.url).toBe('/api/echo?limit=10&status=open&status=closed');
    });

    it(`${id(1, 2)} sends a body as JSON, a string as text and bytes as they are`, async () => {
      const json = await client.post<Echo>('echo', { title: 'one' });
      expect(json.body.body).toBe('{"title":"one"}');
      expect(json.body.headers['content-type']).toBe('application/json');
      const text = await client.put<Echo>('/echo', 'plain');
      expect(text.body.headers['content-type']).toBe('text/plain; charset=utf-8');
      const bytes = await client.patch<Echo>('/echo', new Uint8Array([65, 66]));
      expect(bytes.body.body).toBe('AB');
      expect(bytes.body.headers['content-type']).toBe('application/octet-stream');
    });

    it(`${id(1, 3)} sends the correlation id of the context and the token`, async () => {
      const withToken = new HttpClient({
        baseUrl: `${origin}/api`,
        tokenProvider: () => Promise.resolve('secret'),
      });
      // The configured name (`Correlation-Id` unless renamed); the echo server lowercases it.
      const correlationName = correlation.header?.toLowerCase() ?? 'correlation-id';
      await asl.run('test', async () => {
        const res = await withToken.delete<Echo>('/echo');
        expect(res.body.headers[correlationName]).toBe(asl.correlationId);
        expect(res.body.headers['authorization']).toBe('Bearer secret');
        const bare = await withToken.get<Echo>('/echo', { shouldSendToken: false });
        expect(bare.body.headers['authorization']).toBeUndefined();
      });
      const quiet = new HttpClient({ baseUrl: `${origin}/api`, shouldSendCorrelationId: false });
      await asl.run('test', async () => {
        const res = await quiet.get<Echo>('/echo');
        expect(res.body.headers[correlationName]).toBeUndefined();
      });
    });
  });

  describe(`${id(2)} answers`, () => {
    it(`${id(2, 1)} reads JSON, text and bytes by the content type; empty is undefined`, async () => {
      expect((await client.get('/text')).body).toBe('plain');
      expect([...(await client.get<Uint8Array>('/bytes')).body]).toEqual([1, 2, 3]);
      const empty = await client.get('/empty');
      expect(empty.status).toBe(204);
      expect(empty.body).toBeUndefined();
      expect((await client.head('/echo')).body).toBeUndefined();
    });

    it(`${id(2, 2)} adds the duration and its kind to the headers`, async () => {
      const res = await client.get('/slow', { durationThreshold: { warnMs: 50, errorMs: 5000 } });
      expect(Number(res.headers[DURATION_HEADER_KEY])).toBeGreaterThanOrEqual(100);
      expect(res.headers[DURATION_KIND_HEADER_KEY]).toBe('warn');
      expect(res.headers['content-type']).toBe('application/json');
    });

    it(`${id(2, 3)} a body that cannot be read is HttpClientBodyError`, async () => {
      await expect(client.get('/broken')).rejects.toBeInstanceOf(HttpClientBodyError);
    });
  });

  describe(`${id(4)} streams`, () => {
    const text = (chunks: readonly Uint8Array[]): string =>
      chunks.map((c) => new TextDecoder().decode(c)).join('');

    it(`${id(4, 1)} gives the body as it comes; the time limit runs until the headers`, async () => {
      const started = performance.now();
      const answer = await client.stream('GET', '/stream', { timeoutMs: 50 });
      expect(answer.status).toBe(200);
      expect(answer.headers['content-type']).toBe('text/event-stream');
      const chunks: Uint8Array[] = [];
      let firstAt = 0;
      for await (const chunk of answer.body) {
        firstAt ||= performance.now() - started;
        chunks.push(chunk);
      }
      expect(text(chunks)).toBe('ab');
      expect(firstAt).toBeLessThan(90);
    });

    it(`${id(4, 2)} an error status is thrown like a request's; headers too late time out`, async () => {
      await expect(client.stream('GET', '/locked')).rejects.toBeInstanceOf(SuiteLockedError);
      await expect(client.stream('GET', '/slow', { timeoutMs: 30 })).rejects.toBeInstanceOf(
        HttpClientTimeoutError,
      );
    });

    it(`${id(4, 3)} a connection that breaks while reading is HttpClientNetworkError`, async () => {
      const answer = await client.stream('GET', '/stream-break');
      const read = async (): Promise<void> => {
        for await (const chunk of answer.body) {
          expect(chunk.length).toBeGreaterThan(0);
        }
      };
      await expect(read()).rejects.toBeInstanceOf(HttpClientNetworkError);
    });

    it(`${id(4, 4)} breaking off the loop ends the request`, async () => {
      streams.isClosed = false;
      const answer = await client.stream('GET', '/stream-endless');
      for await (const chunk of answer.body) {
        expect(chunk.length).toBeGreaterThan(0);
        break;
      }
      await expect.poll(() => streams.isClosed, { timeout: 1000 }).toBe(true);
    });
  });

  describe(`${id(5)} uploads`, () => {
    it(`${id(5, 1)} a body stream goes out as it comes, as octet-stream`, async () => {
      uploads.isSecondMade = false;
      uploads.wasFirstEarly = false;
      async function* body(): AsyncGenerator<Uint8Array> {
        yield new TextEncoder().encode('a');
        await testTool.settle(80);
        uploads.isSecondMade = true;
        yield new TextEncoder().encode('b');
      }
      const answer = await client.post<{ text: string; contentType: string }>('/upload', body());
      expect(answer.body).toEqual({ text: 'ab', contentType: 'application/octet-stream' });
      expect(uploads.wasFirstEarly).toBe(options.streamsUploads ?? true);
    });
  });

  describe(`${id(3)} errors`, () => {
    it(`${id(3, 1)} an error status is the class of that status, the body sensitive`, async () => {
      const error: unknown = await testTool.rejectionOf(client.get('/missing'));
      expect(error).toBeInstanceOf(NotFoundError);
      const { params, sensitive } = error as NotFoundError;
      expect(params).toMatchObject({ method: 'GET', url: `${origin}/api/missing`, status: 404 });
      expect(params['durationKind']).toBe('expected');
      expect(sensitive['body']).toBe('no such order');
    });

    it(`${id(3, 2)} a known error of the service is revived; an unknown one is not`, async () => {
      const locked: unknown = await testTool.rejectionOf(client.get('/locked'));
      expect(locked).toBeInstanceOf(SuiteLockedError);
      expect((locked as SuiteLockedError).params['orderId']).toBe(7);
      const stranger: unknown = await testTool.rejectionOf(client.get('/unknown'));
      expect(stranger).toBeInstanceOf(ConflictError);
      expect((stranger as ConflictError).name).toBe('ConflictError');
    });

    it(`${id(3, 3)} a timeout is HttpClientTimeoutError`, async () => {
      const error: unknown = await testTool.rejectionOf(client.get('/slow', { timeoutMs: 30 }));
      expect(error).toBeInstanceOf(HttpClientTimeoutError);
      expect((error as HttpClientTimeoutError).params).toMatchObject({
        method: 'GET',
        url: `${origin}/api/slow`,
        timeoutMs: 30,
      });
    });

    it(`${id(3, 4)} a server that cannot be reached is HttpClientNetworkError`, async () => {
      const closed = createServer();
      const address = await listen(closed);
      await close(closed);
      const nowhere = new HttpClient({ baseUrl: address });
      await expect(nowhere.get('/x')).rejects.toBeInstanceOf(HttpClientNetworkError);
    });

    it(`${id(3, 5)} a canceled request is HttpClientCanceledError`, async () => {
      const controller = new AbortController();
      const pending = client.get('/slow', { signal: controller.signal });
      setTimeout(() => {
        controller.abort();
      }, 20);
      await expect(pending).rejects.toBeInstanceOf(HttpClientCanceledError);
    });

    it(`${id(3, 6)} the services of the answer stay with the revived error`, async () => {
      const locked: unknown = await testTool.rejectionOf(client.get('/locked'));
      expect(errorServices.find(locked as SuiteLockedError)).toEqual([
        'stock-service',
        'order-service',
      ]);
    });
  });

  describe(`${id(7)} limits`, () => {
    it(`${id(7, 1)} a body over maxResponseBytes is HttpClientResponseTooLargeError; one within it is read`, async () => {
      const bytes = await client.get('/large', { maxResponseBytes: 2048 });
      expect((bytes.body as Uint8Array).byteLength).toBe(2048);
      const failed = await testTool.rejectionOf(() =>
        client.get('/large', { maxResponseBytes: 1024 }),
      );
      expect(failed).toBeInstanceOf(HttpClientResponseTooLargeError);
      expect((failed as HttpClientResponseTooLargeError).params).toMatchObject({
        method: 'GET',
        url: `${origin}/api/large`,
        limitBytes: 1024,
      });
    });

    it(`${id(7, 2)} a body without a Content-Length and without an end is cut at the limit`, async () => {
      larges.isClosed = false;
      const limited = new HttpClient({ baseUrl: `${origin}/api`, maxResponseBytes: 64 * 1024 });
      await expect(limited.get('/large-endless', { timeoutMs: 5000 })).rejects.toBeInstanceOf(
        HttpClientResponseTooLargeError,
      );
      await expect.poll(() => larges.isClosed, { timeout: 1000 }).toBe(true);
    });

    it(`${id(7, 3)} the body of an error status of a stream is read within the time limit`, async () => {
      const started = performance.now();
      await expect(
        client.stream('GET', '/error-endless', { timeoutMs: 100 }),
      ).rejects.toBeInstanceOf(InternalServerError);
      expect(performance.now() - started).toBeLessThan(1000);
    });
  });

  describe(`${id(6)} redirects`, () => {
    it(`${id(6, 1)} a redirect is the answer, never followed to another host`, async () => {
      redirects.hits = 0;
      const withToken = new HttpClient({
        baseUrl: `${origin}/api`,
        tokenProvider: () => 'secret',
      });
      await asl.run('test', async () => {
        const res = await withToken.get('/redirect');
        expect(res.status).toBe(302);
        expect(res.headers['location']).toBe(redirects.target);
        const posted = await withToken.post('/redirect', { a: 1 });
        expect(posted.status).toBe(302);
        const streamed = await withToken.stream('GET', '/redirect');
        expect(streamed.status).toBe(302);
        for await (const chunk of streamed.body) {
          expect(chunk).toBeDefined();
        }
      });
      expect(redirects.hits).toBe(0);
    });
  });
}
