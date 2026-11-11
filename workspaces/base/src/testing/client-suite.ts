import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  asl,
  ConflictError,
  correlation,
  ErrorDef,
  errorServices,
  NotFoundError,
  provider,
} from '@leyyo/core';
import {
  DURATION_HEADER_KEY,
  DURATION_KIND_HEADER_KEY,
  HttpClient,
  HttpClientBodyError,
  HttpClientCanceledError,
  HttpClientNetworkError,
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

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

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
      await wait(150);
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
    case '/api/empty':
      response.writeHead(204);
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

/** Runs the shared tests as file `file` of the provider's tests. */
export function httpClientSuite(
  file: number,
  attach: (options: HttpClientOptions) => HttpClientProvider,
): void {
  const id = (suite: number, test?: number): string =>
    `[${String(file)}.${String(suite)}${test === undefined ? '' : `.${String(test)}`}]`;
  const server = createServer((request, response) => {
    void answer(request, response);
  });
  let origin = '';
  let client: HttpClient;

  beforeAll(async () => {
    origin = await listen(server);
    attach({ timeoutMs: 1000 });
    client = new HttpClient({ baseUrl: `${origin}/api` });
  });

  afterAll(async () => {
    provider.$testClear('http-client');
    await close(server);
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

  describe(`${id(3)} errors`, () => {
    it(`${id(3, 1)} an error status is the class of that status, the body sensitive`, async () => {
      const error: unknown = await client.get('/missing').catch((e: unknown) => e);
      expect(error).toBeInstanceOf(NotFoundError);
      const { params, sensitive } = error as NotFoundError;
      expect(params).toMatchObject({ method: 'GET', url: `${origin}/api/missing`, status: 404 });
      expect(params['durationKind']).toBe('expected');
      expect(sensitive['body']).toBe('no such order');
    });

    it(`${id(3, 2)} a known error of the service is revived; an unknown one is not`, async () => {
      const locked: unknown = await client.get('/locked').catch((e: unknown) => e);
      expect(locked).toBeInstanceOf(SuiteLockedError);
      expect((locked as SuiteLockedError).params['orderId']).toBe(7);
      const stranger: unknown = await client.get('/unknown').catch((e: unknown) => e);
      expect(stranger).toBeInstanceOf(ConflictError);
      expect((stranger as ConflictError).name).toBe('ConflictError');
    });

    it(`${id(3, 3)} a timeout is HttpClientTimeoutError`, async () => {
      const error: unknown = await client.get('/slow', { timeoutMs: 30 }).catch((e: unknown) => e);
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
      const locked: unknown = await client.get('/locked').catch((e: unknown) => e);
      expect(errorServices.find(locked as SuiteLockedError)).toEqual([
        'stock-service',
        'order-service',
      ]);
    });
  });
}
