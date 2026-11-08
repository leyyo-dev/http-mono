import { afterEach, describe, expect, it } from 'vitest';
import { provider } from '@leyyo/core';
import { HttpClient, MemoryHttpClientProvider } from '@leyyo/http';

afterEach(() => {
  provider.$testClear('http-client');
});

describe('[5.1] MemoryHttpClientProvider', () => {
  it('[5.1.1] every request goes to the handler, and its reply comes back', async () => {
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
    const reply = await new HttpClient({ baseUrl: 'http://orders/orders-api' }).get('/orders/1');
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ ok: true });
    expect(seen).toEqual(['GET http://orders/orders-api/orders/1']);
  });

  it('[5.1.2] a setup without a handler fails at attach', () => {
    expect(() => MemoryHttpClientProvider.create().attach()).toThrow(
      expect.objectContaining({ code: 'leyyo.http.client.no-handler' }),
    );
  });
});
