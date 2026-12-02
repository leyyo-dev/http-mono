import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { provider } from '@leyyo/core';
import { HttpClient } from '@leyyo/http';
import { MemoryHttpClientProvider } from '@leyyo/http/testing';

afterEach(() => {
  provider.$testClear('http-client');
});

describe('MemoryHttpClientProvider', () => {
  test('[http-t166] every request goes to the handler, and its reply comes back', async () => {
    const seen: string[] = [];
    MemoryHttpClientProvider.create()
      .client({ timeoutMs: 100 })
      .handle((request) => {
        seen.push(`${request.method} ${request.url}`);
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: new TextEncoder().encode(JSON.stringify({ ok: true })),
        };
      })
      .attach();
    const reply = await new HttpClient({ baseUrl: 'https://orders/orders-api' }).get('/orders/1');
    assert.equal(reply.status, 200);
    testMatch.same(reply.body, { ok: true });
    testMatch.same(seen, ['GET https://orders/orders-api/orders/1']);
  });

  test('[http-t167] a setup without a handler fails at attach', () => {
    assert.throws(
      () => MemoryHttpClientProvider.create().attach(),
      testMatch.error({ code: 'leyyo.http.client.no-handler' }),
    );
  });
});
