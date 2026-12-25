import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { afterAll, afterEach, beforeAll, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { provider } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { HttpClient, HttpClientCanceledError } from '@leyyo/http';
import { SuperagentProvider } from '@leyyo/http-superagent';

let server: Server;

beforeAll(async () => {
  server = createServer((_request, response) => response.end());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});

afterAll(() => {
  server.close();
});

afterEach(() => {
  provider.$testClear('http-client');
});

test('[http-t371] a canceled request ends its body stream at once, also while the stream has no next chunk', async () => {
  SuperagentProvider.create().client({ timeoutMs: 5000 }).attach();
  const client = new HttpClient({
    baseUrl: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
  });
  const ended = { node: false, web: false };
  const node = new Readable({
    read: () => undefined,
    destroy: (_e, done) => {
      ended.node = true;
      done(null);
    },
  });
  node.push('first');
  const web = new ReadableStream<Uint8Array>({
    start: (controller) => {
      controller.enqueue(new Uint8Array([1]));
    },
    cancel: () => {
      ended.web = true;
    },
  });
  for (const body of [node, web]) {
    const abort = new AbortController();
    const sent = testTool.rejectionOf(client.post('/files', body, { signal: abort.signal }));
    setTimeout(() => {
      abort.abort();
    }, 20);
    assert.ok((await sent) instanceof HttpClientCanceledError);
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(ended, { node: true, web: true });
});
