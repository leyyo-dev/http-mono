import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { routesOf } from '@leyyo/common-http';
import { getFqn, provider } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { HookServerApi, HttpClient, httpHookTransport } from '@leyyo/http';
import { FakeHttpClientProvider } from '@leyyo/http/testing';

/** Whether a route of the contract takes the call: its method, and its path with one channel. */
const isServed = (method: string | undefined, url: string | undefined): boolean =>
  routesOf(HookServerApi).some((r) => {
    const path = r.path.replace(':channel', '[a-z0-9.-]+');
    return r.method === method && new RegExp(`^${path}$`).test(new URL(url ?? '').pathname);
  });

afterEach(() => {
  provider.$testClear('http-client');
});

describe('the contract of a hook server', () => {
  test('[http-t384] every call of the hook transport has its route in the contract', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 1000 }).attach();
    fake.answer = () => FakeHttpClientProvider.reply(200, { items: [{ n: 1 }], ids: ['a'] });
    const transport = httpHookTransport(new HttpClient({ baseUrl: 'https://panel.example.com' }), {
      group: 'orders',
      instance: 'pod-1',
      pollMs: 60_000,
    });
    await transport.send('sql.opened', {});
    await transport.request('logger.levels', {});
    const stop = await transport.consume('logger.levels-changed', () => Promise.resolve());
    await new Promise((resolve) => setTimeout(resolve, 100));
    await stop();
    testMatch.same(
      fake.sent.map((r) => `${r.method} ${new URL(r.url).pathname}`),
      [
        'POST /leyyo/hooks/sql.opened',
        'POST /leyyo/hooks/logger.levels/request',
        'GET /leyyo/hooks/logger.levels-changed',
        'POST /leyyo/hooks/logger.levels-changed/ack',
      ],
    );
    for (const { method, url } of fake.sent) {
      assert.equal(isServed(method, url), true, `${method} ${url}`);
    }
  });

  test("[http-t385] the contract carries Leyyo's FQN, so a controller of any namespace may serve it", () => {
    assert.equal(getFqn(HookServerApi), 'leyyo.http.HookServerApi');
  });
});
