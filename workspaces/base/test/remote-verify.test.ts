import { strict as assert } from 'node:assert';
import { afterEach, describe, test } from 'vitest';
import { lifecycle, Output, provider, testResets } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { contract, Get, HttpApi } from '@leyyo/common-http';
import { HttpClientHost, Remote } from '@leyyo/http';
import { MemoryHttpClientProvider } from '@leyyo/http/testing';

@HttpApi('/items')
class ItemApi {
  @Get('/count')
  @Output('leyyo.core.Integer')
  count(): Promise<number> {
    return contract();
  }

  @Get('/sum')
  @Output('leyyo.core.Integer')
  sum(): Promise<number> {
    return contract();
  }

  @Get('/max')
  @Output('leyyo.core.Integer')
  max(): Promise<number> {
    return contract();
  }
}

/** No time limit of its own; `max` is its own code and never goes out. */
@Remote({ baseUrl: 'https://items.local/item-service' })
class ItemRemote extends ItemApi {
  override max(): Promise<number> {
    return Promise.resolve(1);
  }
}

/** A provider without a time limit. */
const memory = (): ReturnType<typeof MemoryHttpClientProvider.create> =>
  MemoryHttpClientProvider.create().handle(() => ({
    status: 200,
    headers: {},
    body: new Uint8Array(),
  }));

const codeOf = (e: unknown): unknown => (e as { code?: unknown }).code;

afterEach(async () => {
  await testResets.$testRun();
  provider.$testClear('http-client');
});

describe('the remotes at the end of the start', () => {
  test('[http-t379] a route without a time limit at any level stops the start, all of them in one error', async () => {
    memory().attach();
    const error = await testTool.rejectionOf(() => new HttpClientHost().verify());
    assert.equal(codeOf(error), 'leyyo.http.remote.missing-timeout');
    assert.match((error as Error).message, /ItemRemote\.count, ItemRemote\.sum$/);
  });

  test('[http-t380] a time limit of the provider is enough, and without a provider nothing is checked', async () => {
    await new HttpClientHost().verify();
    memory().client({ timeoutMs: 1000 }).attach();
    await new HttpClientHost().verify();
    assert.equal(await new ItemRemote().max(), 1);
  });

  test('[http-t381] a remote whose address is no http address stops the start of the application', async () => {
    let wrongAddress = 'ftp://carts.local';
    @Remote({ baseUrl: () => wrongAddress, timeoutMs: 1000 })
    class CartRemote extends ItemApi {}
    memory().client({ timeoutMs: 1000 }).attach();
    const error = await testTool.rejectionOf(() => lifecycle.start());
    assert.equal(codeOf(error), 'leyyo.http.client.invalid-base-url');
    // The client is built once it can be: the next start reads the address again.
    wrongAddress = 'https://carts.local';
    await new HttpClientHost().verify();
    assert.ok(new CartRemote());
  });
});
