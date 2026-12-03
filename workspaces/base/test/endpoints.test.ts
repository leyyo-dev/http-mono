import { strict as assert } from 'node:assert';
import { afterEach, describe, test } from 'vitest';
import {
  config,
  hub,
  Output,
  provider,
  type HookTransport,
  type ProviderFactory,
  testResets,
} from '@leyyo/core';
import { contract, Get, HttpApi, Path } from '@leyyo/common-http';
import { Field, Input } from '@leyyo/core';
import {
  HttpClientHost,
  HttpClientProvider,
  HttpClientSetup,
  Remote,
  type HttpClientReply,
  type HttpClientSetupOptions,
} from '@leyyo/http';

/** Answers every request with 200 and `1`. */
class FakeProvider extends HttpClientProvider<undefined> {
  readonly native = undefined;

  static create(): HttpClientSetup<FakeProvider> {
    const factory: ProviderFactory<FakeProvider, HttpClientSetupOptions> = (o, n) =>
      new FakeProvider(n, o);
    return new HttpClientSetup(undefined, factory);
  }

  protected constructor(name: string | undefined, options: Readonly<HttpClientSetupOptions>) {
    super('fake', name, options.client);
  }

  send(): Promise<HttpClientReply> {
    return Promise.resolve({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: new TextEncoder().encode('1'),
    });
  }
}

class ItemIdDto {
  @Path()
  @Field('leyyo.core.Integer')
  itemId!: number;
}

@HttpApi('/items')
class ItemApi {
  @Get('/:itemId')
  @Input(ItemIdDto)
  @Output('leyyo.core.Integer')
  one(input: ItemIdDto): Promise<number> {
    return contract(input);
  }
}

@Remote({ baseUrl: () => 'https://gw/item-service', timeoutMs: 1000 })
class ItemRemote extends ItemApi {}

/** The reports the hub sends. */
function central(): { channel: string; data: Record<string, unknown> }[] {
  const sent: { channel: string; data: Record<string, unknown> }[] = [];
  const transport: HookTransport = {
    send: (channel, data) => {
      sent.push({ channel, data: data as Record<string, unknown> });
      return Promise.resolve();
    },
    request: () => Promise.resolve(undefined as never),
    consume: () => Promise.resolve(() => Promise.resolve()),
  };
  hub.use(transport);
  return sent;
}

afterEach(async () => {
  await hub.stop();
  hub.$testReset();
  await testResets.$testRun();
  provider.$testClear('http-client');
  config.$testReset();
});

describe('call endpoints', () => {
  test('[http-t123] a remote route is declared at bootstrap with the path the service serves', async () => {
    const sent = central();
    FakeProvider.create().attach();
    await new HttpClientHost().attach();
    const declared = sent.filter((s) => s.channel === 'http.endpoint-declared');
    assert.equal(declared.length, 1);
    const [first] = declared;
    assert.ok(first);
    assert.equal(first.data['target'], '/item-service/items/:itemId');
    assert.equal(first.data['role'], 'client');
    assert.equal(first.data['method'], 'GET');
    assert.equal(first.data['source'], 'ItemRemote');
    assert.equal(first.data['tech'], 'fake');
    // The service it calls: the first segment of the path of baseUrl, its context path.
    assert.equal(first.data['remote'], 'item-service');
  });

  test('[http-t124] the first call is observed once; a call before bootstrap declares first', async () => {
    const sent = central();
    FakeProvider.create().attach();
    const remote = new ItemRemote();
    assert.equal(await remote.one(Object.assign(new ItemIdDto(), { itemId: 7 })), 1);
    assert.equal(await remote.one(Object.assign(new ItemIdDto(), { itemId: 8 })), 1);
    assert.deepEqual(
      sent.map((s) => s.channel),
      ['http.endpoint-declared', 'http.endpoint-observed'],
    );
  });

  test('[http-t125] the remote option names the service; a base path without a segment names none', async () => {
    @HttpApi('/carts')
    class CartApi {
      @Get()
      @Output('leyyo.core.Integer')
      list(): Promise<number> {
        return contract();
      }
    }
    @Remote({ baseUrl: 'https://cart-api.local/v2', remote: 'cart-service' })
    class CartRemote extends CartApi {}
    @Remote({ baseUrl: 'https://stock.local' })
    class StockRemote extends CartApi {}
    const sent = central();
    FakeProvider.create().attach();
    await new HttpClientHost().attach();
    const remoteOf = (source: string): unknown =>
      sent.find((s) => s.data['source'] === source)?.data['remote'];
    assert.equal(remoteOf(CartRemote.name), 'cart-service');
    assert.equal(remoteOf(StockRemote.name), undefined);
    assert.ok(sent.some((s) => s.data['source'] === StockRemote.name));
  });

  test('[http-t126] a base path with a malformed percent sequence names the service as written', async () => {
    @HttpApi('/bins')
    class BinApi {
      @Get()
      @Output('leyyo.core.Integer')
      list(): Promise<number> {
        return contract();
      }
    }
    @Remote({ baseUrl: 'https://gw/bin%zz-service', timeoutMs: 1000 })
    class BinRemote extends BinApi {}
    const sent = central();
    FakeProvider.create().attach();
    await new HttpClientHost().attach();
    assert.equal(
      sent.find((s) => s.data['source'] === BinRemote.name)?.data['remote'],
      'bin%zz-service',
    );
    assert.equal(await new BinRemote().list(), 1);
  });
});
