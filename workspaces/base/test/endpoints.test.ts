import { strict as assert } from 'node:assert';
import { afterEach, describe, test } from 'vitest';
import {
  callEndpointTool,
  config,
  hub,
  logger,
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

  test('[http-t359] a hub attached after the bootstrap learns the routes of the remotes from their classes, with no warning of early endpoints', async () => {
    const lines = logger.$testCapture();
    FakeProvider.create().attach();
    await new HttpClientHost().attach();
    assert.deepEqual(callEndpointTool.declared, []);
    const sent = central();
    const mine = sent.filter((s) => s.data['source'] === ItemRemote.name);
    assert.deepEqual(
      mine.map((s) => [
        s.channel,
        s.data['method'],
        s.data['target'],
        s.data['remote'],
        s.data['tech'],
      ]),
      [['http.endpoint-declared', 'GET', '/item-service/items/:itemId', 'item-service', 'fake']],
    );
    assert.ok(
      sent.every((s) => s.channel === 'http.endpoint-declared' && s.data['role'] === 'client'),
    );
    assert.deepEqual(
      lines.filter((l) => l.error?.code === 'leyyo.core.hub.endpoints.early'),
      [],
    );
    // A route declared before the hub is observed at its first call after it.
    const before = sent.length;
    assert.equal(await new ItemRemote().one(Object.assign(new ItemIdDto(), { itemId: 7 })), 1);
    assert.deepEqual(
      sent.slice(before).map((s) => [s.channel, s.data['source']]),
      [['http.endpoint-observed', ItemRemote.name]],
    );
  });

  test('[http-t360] only the remotes declared so far are read: one declared by its first call is, one whose address cannot be read yet is not', async () => {
    const address: { url?: string } = {};
    @HttpApi('/crates')
    class CrateApi {
      @Get()
      @Output('leyyo.core.Integer')
      list(): Promise<number> {
        return contract();
      }
    }
    @Remote({ baseUrl: () => address.url ?? 'not an address', timeoutMs: 1000 })
    class CrateRemote extends CrateApi {}
    const lines = logger.$testCapture();
    FakeProvider.create().attach();
    // No bootstrap: the first call declares its class.
    assert.equal(await new ItemRemote().one(Object.assign(new ItemIdDto(), { itemId: 7 })), 1);
    const sent = central();
    assert.deepEqual(
      sent.map((s) => [s.channel, s.data['source']]),
      [['http.endpoint-declared', ItemRemote.name]],
    );
    assert.deepEqual(
      lines.filter((l) => l.error?.code === 'leyyo.core.hub.endpoints.early'),
      [],
    );
    // Once its address is there it declares itself, at the bootstrap or its first call.
    address.url = 'https://gw/crate-service';
    assert.equal(await new CrateRemote().list(), 1);
    assert.deepEqual(
      sent.filter((s) => s.data['source'] === CrateRemote.name).map((s) => s.channel),
      ['http.endpoint-declared', 'http.endpoint-observed'],
    );
  });

  test('[http-t361] without a transport of the hub nothing is kept and the remotes are never read again, also when the hub starts', async () => {
    let reads = 0;
    @HttpApi('/trays')
    class TrayApi {
      @Get()
      @Output('leyyo.core.Integer')
      list(): Promise<number> {
        return contract();
      }
    }
    @Remote({
      baseUrl: () => {
        reads += 1;
        return 'https://gw/tray-service';
      },
      timeoutMs: 1000,
    })
    class TrayRemote extends TrayApi {}
    const lines = logger.$testCapture();
    FakeProvider.create().attach();
    await new HttpClientHost().attach();
    assert.equal(await new TrayRemote().list(), 1);
    const before = reads;
    await hub.start();
    assert.equal(reads, before);
    assert.deepEqual(callEndpointTool.declared, []);
    assert.deepEqual(
      lines.filter((l) => l.error?.code === 'leyyo.core.hub.endpoints.early'),
      [],
    );
  });
});
