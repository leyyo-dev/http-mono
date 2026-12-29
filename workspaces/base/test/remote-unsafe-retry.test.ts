import { strict as assert } from 'node:assert';
import { afterEach, describe, test } from 'vitest';
import { MultipleError, Output, provider, testResets } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { contract, EventStream, Get, HttpApi, Post } from '@leyyo/common-http';
import { HttpClientHost, Remote, Retry } from '@leyyo/http';
import { MemoryHttpClientProvider } from '@leyyo/http/testing';

@HttpApi('/orders')
class OrderApi {
  @Get('/count')
  @Output('leyyo.core.Integer')
  count(): Promise<number> {
    return contract();
  }

  @Post()
  @Output('leyyo.core.Integer')
  create(): Promise<number> {
    return contract();
  }

  @Post('/feed')
  @EventStream()
  @Output('leyyo.core.Integer')
  feed(): AsyncIterable<number> {
    return contract();
  }
}

@Remote({ baseUrl: 'https://orders.local/order-service', timeoutMs: 1000 })
class OrderRemote extends OrderApi {
  @Retry({ times: 1 })
  override create(): Promise<number> {
    return contract();
  }

  @Retry({ times: 1 })
  override feed(): AsyncIterable<number> {
    return contract();
  }
}

/** Named by its developer: the service takes an idempotency key. No time limit of its own. */
@Remote({ baseUrl: 'https://keyed.local/keyed-service' })
class KeyedRemote extends OrderApi {
  @Retry({ times: 1, methods: ['POST'] })
  override create(): Promise<number> {
    return contract();
  }
}

const sent: string[] = [];
const memory = (): ReturnType<typeof MemoryHttpClientProvider.create> =>
  MemoryHttpClientProvider.create().handle((request) => {
    sent.push(request.url);
    return { status: 200, headers: {}, body: new Uint8Array() };
  });

afterEach(async () => {
  sent.length = 0;
  await testResets.$testRun();
  provider.$testClear('http-client');
});

describe('@Retry on a route that is not safe to repeat', () => {
  test('[http-t398] stops the start in one error with the routes without a time limit; alone it is thrown as it is, also without a provider', async () => {
    const alone = await testTool.rejectionOf(() => new HttpClientHost().verify());
    testMatch.like(alone, {
      code: 'leyyo.http.remote.unsafe-retry',
      params: { routes: ['OrderRemote.create', 'OrderRemote.feed'], methods: ['POST'] },
    });
    memory().attach();
    const error = await testTool.rejectionOf(() => new HttpClientHost().verify());
    assert.ok(error instanceof MultipleError);
    testMatch.like(error.items, [
      { code: 'leyyo.http.remote.unsafe-retry' },
      {
        code: 'leyyo.http.remote.missing-timeout',
        params: { routes: ['KeyedRemote.count', 'KeyedRemote.create', 'KeyedRemote.feed'] },
      },
    ]);
    assert.ok(new KeyedRemote());
  });

  test('[http-t399] a call without a start is refused and nothing is sent, an event stream too', async () => {
    memory().attach();
    const remote = new OrderRemote();
    const refused = testMatch.error({ code: 'leyyo.http.remote.unsafe-retry' });
    await assert.rejects(remote.create(), refused);
    const read = async (): Promise<void> => {
      for await (const order of remote.feed()) {
        assert.fail(`an event came: ${String(order)}`);
      }
    };
    await assert.rejects(read(), refused);
    assert.deepEqual(sent, []);
  });
});
