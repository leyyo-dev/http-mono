import { afterAll, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { provider } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { HttpClient, HttpClientNetworkError } from '@leyyo/http';
import { AxiosProvider } from '@leyyo/http-axios';

let server: Server;
let origin = '';

beforeAll(async () => {
  server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{"ok":true}');
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve();
    });
  });
  origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  AxiosProvider.create().client({ timeoutMs: 1000 }).attach();
  // A proxy that is not there: a request that follows it fails.
  vi.stubEnv('HTTP_PROXY', 'http://127.0.0.1:1');
  vi.stubEnv('http_proxy', 'http://127.0.0.1:1');
});

afterAll(async () => {
  vi.unstubAllEnvs();
  provider.$testClear('http-client');
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
});

describe('axios and proxies', () => {
  test('[http-t274] a guarded request never goes through HTTP_PROXY, which would hide its target from the guard', async () => {
    const open = new HttpClient({ baseUrl: origin });
    const error = await testTool.rejectionOf(open.get('/'));
    assert.ok(error instanceof HttpClientNetworkError, 'the unguarded client follows the proxy');
    const guarded = new HttpClient({
      baseUrl: origin,
      addressGuard: { allowHosts: ['127.0.0.1'] },
    });
    const res = await guarded.get('/');
    assert.equal(res.status, 200);
  });
});
