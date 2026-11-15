import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BadRequestError,
  ConflictError,
  Container,
  DeveloperError,
  ErrorDef,
  Field,
  Input,
  Output,
  provider,
  ServiceUnavailableError,
  stereotypes,
} from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { retryTool } from '@leyyo/util-retry';
import {
  Body,
  contract,
  Cookie,
  Delete,
  EventStream,
  Get,
  Header,
  HttpApi,
  HttpList,
  PageQuery,
  Patch,
  Path,
  Post,
  Put,
  Throws,
  Upload,
  Version,
  type HttpFile,
} from '@leyyo/common-http';
import {
  Duration,
  HttpClientBodyError,
  HttpClientNetworkError,
  HttpClientResponseTooLargeError,
  MemoryHttpClientProvider,
  Remote,
  Retry,
  Timeout,
  type HttpClientReply,
  type HttpClientRequest,
} from '@leyyo/http';
import { FakeHttpClientProvider } from '@leyyo/http/testing';

const ENCODER = new TextEncoder();
const reply = (status: number, body?: unknown): HttpClientReply =>
  FakeHttpClientProvider.reply(status, body);
const textOf = (request: HttpClientRequest | undefined): string =>
  FakeHttpClientProvider.textOf(request);

@ErrorDef({ message: 'Order {{orderId}} is locked', fqn: 'test.remote.OrderLockedError' })
class OrderLockedError extends ConflictError {}

class OrderDto {
  @Field('integer') id!: number;
  @Field('text') title!: string;
}

class OrderIdDto {
  @Path() @Field('integer') orderId!: number;
}

class NewOrderDto {
  @Field('text') title!: string;
  @Header('Accept-Language') @Field('text | undefined') language?: string;
}

class OrderQuery extends PageQuery {
  @Field('text | undefined') title?: string;
}

class AvatarDto {
  @Path() @Field('integer') orderId!: number;
  @Body() @Field('text') caption!: string;
  @Upload() @Field('leyyo.http.HttpFile') image!: HttpFile;
}

@HttpApi('/orders')
class OrderApi {
  @Get('/:orderId')
  @Input(OrderIdDto)
  @Output(OrderDto)
  @Throws(OrderLockedError)
  one(input: OrderIdDto): Promise<OrderDto> {
    return contract(input);
  }

  @Get()
  @Input(OrderQuery)
  @Output(HttpList.type(OrderDto))
  list(input: OrderQuery): Promise<HttpList<OrderDto>> {
    return contract(input);
  }

  @Post()
  @Input(NewOrderDto)
  @Output(OrderDto)
  create(input: NewOrderDto): Promise<OrderDto> {
    return contract(input);
  }

  @Delete('/:orderId')
  @Input(OrderIdDto)
  remove(input: OrderIdDto): Promise<void> {
    return contract(input);
  }

  @Post('/:orderId/avatar')
  @Input(AvatarDto)
  avatar(input: AvatarDto): Promise<void> {
    return contract(input);
  }

  @Get('/count')
  count(): Promise<number> {
    return contract();
  }
}

@Remote({ baseUrl: () => 'http://gw/order-service', timeoutMs: 1000 })
class OrderRemote extends OrderApi {
  @Timeout(50)
  @Duration({ warnMs: 10 })
  @Retry({ times: 2, delayMs: 1 })
  override one(input: OrderIdDto): Promise<OrderDto> {
    return contract(input);
  }

  override count(): Promise<number> {
    return Promise.resolve(42);
  }
}

const attach = (): FakeHttpClientProvider => {
  const fake = FakeHttpClientProvider.create().attach();
  fake.answer = () => reply(204);
  return fake;
};

afterEach(() => {
  provider.$testClear('http-client');
  vi.restoreAllMocks();
});

/** Makes the waits of an event stream between its connections instant; gives back their lengths. */
function waits(): number[] {
  const asked: number[] = [];
  vi.spyOn(retryTool, 'wait').mockImplementation((ms: number) => {
    asked.push(ms);
    return Promise.resolve();
  });
  return asked;
}

describe('[2.1] calls', () => {
  it('[2.1.1] path, query and headers go where their sources say; the answer is cast', async () => {
    const fake = attach();
    fake.replies = [reply(200, { id: '7', title: 'seven' })];
    const order = await new OrderRemote().one({ orderId: 7 });
    expect(order).toBeInstanceOf(OrderDto);
    expect(order).toEqual({ id: 7, title: 'seven' });
    expect(fake.sent[0]).toMatchObject({ method: 'GET', url: 'http://gw/order-service/orders/7' });
    fake.replies = [reply(200, { items: [{ id: 1, title: 'a' }], pagination: { total: 1 } })];
    const list = await new OrderRemote().list(
      Object.assign(new OrderQuery(), { limit: 5, title: 'a' }),
    );
    expect(list).toBeInstanceOf(HttpList);
    expect(list.items[0]).toBeInstanceOf(OrderDto);
    expect(fake.sent[1]?.url).toBe('http://gw/order-service/orders?limit=5&offset=0&title=a');
  });

  it('[2.1.2] the body is JSON of the body fields; a header field is a header', async () => {
    const fake = attach();
    fake.replies = [reply(201, { id: 9, title: 'new' })];
    await new OrderRemote().create({ title: 'new', language: 'tr' });
    expect(fake.sent[0]?.method).toBe('POST');
    expect(textOf(fake.sent[0])).toBe('{"title":"new"}');
    expect(fake.sent[0]?.headers['accept-language']).toBe('tr');
    await expect(new OrderRemote().remove({ orderId: 3 })).resolves.toBeUndefined();
    expect(fake.sent[1]).toMatchObject({
      method: 'DELETE',
      url: 'http://gw/order-service/orders/3',
    });
    expect(fake.sent[1]?.body).toBeUndefined();
  });

  it('[2.1.3] files go as a multipart form with the other body fields', async () => {
    const fake = attach();
    const image = new File(['png!'], 'a.png', { type: 'image/png' });
    await new OrderRemote().avatar({ orderId: 2, caption: 'me', image });
    const sent = fake.sent[0];
    expect(sent?.url).toBe('http://gw/order-service/orders/2/avatar');
    expect(sent?.headers['Content-Type']).toMatch(/^multipart\/form-data; boundary=/);
    expect(textOf(sent)).toContain('name="caption"');
    expect(textOf(sent)).toContain('filename="a.png"');
    expect(textOf(sent)).toContain('png!');
  });

  it('[2.1.4] a method the class writes itself stays; a remote is injectable', async () => {
    attach();
    expect(await new OrderRemote().count()).toBe(42);
    const container = new Container({ classes: [OrderRemote] });
    expect(container.get(OrderRemote)).toBeInstanceOf(OrderRemote);
  });

  it('[2.1.6] a remote is a remote; the contract it extends stays a contract', () => {
    expect(stereotypes.of(OrderRemote)?.kind).toBe('remote');
    expect(stereotypes.of(OrderApi)?.kind).toBe('contract');
  });

  it('[2.1.5] cookie fields go as one Cookie header; with a Cookie header field they are refused', async () => {
    class CartDto {
      @Cookie('Session') @Field('text') session!: string;
      @Cookie() @Field('text | undefined') theme?: string;
    }
    class MixedDto extends CartDto {
      @Header('Cookie') @Field('text') raw!: string;
    }
    @HttpApi('/carts')
    class CartApi {
      @Get('')
      @Input(CartDto)
      mine(input: CartDto): Promise<void> {
        return contract(input);
      }

      @Get('/mixed')
      @Input(MixedDto)
      mixed(input: MixedDto): Promise<void> {
        return contract(input);
      }
    }
    @Remote({ baseUrl: 'http://gw/cart-service', timeoutMs: 100 })
    class CartRemote extends CartApi {}

    const fake = attach();
    await new CartRemote().mine({ session: 'a b;c', theme: 'dark' });
    expect(fake.sent[0]?.headers['Cookie']).toBe('Session=a%20b%3Bc; theme=dark');
    await new CartRemote().mine({ session: 's1' });
    expect(fake.sent[1]?.headers['Cookie']).toBe('Session=s1');
    await expect(new CartRemote().mixed({ session: 's', raw: 'x=1' })).rejects.toMatchObject({
      code: 'leyyo.http.remote.cookie-header',
    });
  });
});

describe('[2.2] route options and errors', () => {
  it('[2.2.1] @Timeout and @Duration of the route win over the client', async () => {
    const fake = attach();
    fake.replies = [reply(200, { id: 1, title: 'a' })];
    await new OrderRemote().one({ orderId: 1 });
    expect(fake.sent[0]?.timeoutMs).toBe(50);
    fake.replies = [reply(201, { id: 1, title: 'a' })];
    await new OrderRemote().create({ title: 'a' });
    expect(fake.sent[1]?.timeoutMs).toBe(1000);
  });

  it('[2.2.2] @Retry tries a route again on 502, 503, 504 and failures', async () => {
    const fake = attach();
    fake.replies = [reply(503), reply(503), reply(200, { id: 1, title: 'a' })];
    expect(await new OrderRemote().one({ orderId: 1 })).toMatchObject({ id: 1 });
    expect(fake.sent).toHaveLength(3);
    fake.replies = [reply(503), reply(503), reply(503)];
    await expect(new OrderRemote().one({ orderId: 1 })).rejects.toBeInstanceOf(
      ServiceUnavailableError,
    );
    fake.replies = [
      reply(409, new OrderLockedError({ orderId: 1 }).toPublicJSON()),
      reply(200, { id: 1, title: 'a' }),
    ];
    await expect(new OrderRemote().one({ orderId: 1 })).rejects.toBeInstanceOf(OrderLockedError);
  });

  it('[2.2.3] an answer that does not match @Output is HttpClientBodyError', async () => {
    const fake = attach();
    fake.replies = [reply(200, { id: 'x' })];
    await expect(new OrderRemote().one({ orderId: 1 })).rejects.toBeInstanceOf(HttpClientBodyError);
  });

  it('[2.2.4] a missing path value, retry on a POST and a class without routes are refused', async () => {
    attach();
    await expect(new OrderRemote().one({} as OrderIdDto)).rejects.toMatchObject({
      code: 'leyyo.http.remote.missing-path-param',
    });
    const unsafe = (): unknown => {
      @Remote({ baseUrl: 'http://gw' })
      class Unsafe extends OrderApi {
        @Retry({ times: 1 })
        override create(input: NewOrderDto): Promise<OrderDto> {
          return contract(input);
        }
      }
      return Unsafe;
    };
    expect(unsafe).toThrow(DeveloperError);
    const empty = (): unknown => {
      @Remote({ baseUrl: 'http://gw' })
      class Empty {}
      return Empty;
    };
    expect(empty).toThrow(DeveloperError);
    expect(() => Retry({ times: 0 })).toThrow(DeveloperError);
  });

  it('[2.2.5] PUT and PATCH send their body too', async () => {
    @HttpApi('/notes')
    class NoteApi {
      @Put('/:noteId')
      @Input(NoteDto)
      save(input: NoteDto): Promise<void> {
        return contract(input);
      }

      @Patch('/:noteId')
      @Input(NoteDto)
      touch(input: NoteDto): Promise<void> {
        return contract(input);
      }
    }
    @Remote({ baseUrl: 'http://gw/notes-service', timeoutMs: 100 })
    class NoteRemote extends NoteApi {}
    const fake = attach();
    await new NoteRemote().save({ noteId: 1, text: 'a' });
    await new NoteRemote().touch({ noteId: 1, text: 'b' });
    expect(fake.sent.map((r) => `${r.method} ${r.url} ${textOf(r)}`)).toEqual([
      'PUT http://gw/notes-service/notes/1 {"text":"a"}',
      'PATCH http://gw/notes-service/notes/1 {"text":"b"}',
    ]);
  });

  it('[2.2.6] retry of @Remote tries its idempotent routes; @Retry with methods may retry a POST', async () => {
    @Remote({ baseUrl: 'http://gw', timeoutMs: 1000, retry: { times: 1, delayMs: 1 } })
    class RetriedRemote extends OrderApi {
      @Retry({ times: 1, delayMs: 1, methods: ['POST'] })
      override create(input: NewOrderDto): Promise<OrderDto> {
        return contract(input);
      }
    }
    const fake = attach();
    fake.replies = [reply(503), reply(204)];
    await new RetriedRemote().remove({ orderId: 1 });
    expect(fake.sent.map((r) => r.method)).toEqual(['DELETE', 'DELETE']);
    fake.replies = [reply(502), reply(201, { id: 2, title: 'b' })];
    expect(await new RetriedRemote().create({ title: 'b' })).toMatchObject({ id: 2 });
    expect(fake.sent).toHaveLength(4);
    fake.replies = [reply(503), reply(204)];
    const image = new File(['png!'], 'a.png', { type: 'image/png' });
    await expect(
      new RetriedRemote().avatar({ orderId: 1, caption: 'c', image }),
    ).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(fake.sent).toHaveLength(5);
  });

  it('[2.2.7] @Retry takes the jitter of @leyyo/util-retry and refuses a bad one', () => {
    expect(() => Retry({ times: 1, jitter: 'none' })).not.toThrow();
    expect(() => Retry({ times: 1, jitter: 0.2 })).not.toThrow();
    expect(() => Retry({ times: 1, jitter: 2 })).toThrow(
      expect.objectContaining({ code: 'leyyo.util.retry.invalid-options' }),
    );
  });

  it('[2.2.8] a path value . or .. is a bad request, never sent; other dots stay', async () => {
    const fake = attach();
    for (const orderId of ['..', '.']) {
      const failed = await testTool.rejectionOf(() =>
        new OrderRemote().remove({ orderId } as unknown as OrderIdDto),
      );
      expect(failed).toBeInstanceOf(BadRequestError);
      expect((failed as BadRequestError).params).toMatchObject({
        path: '/orders/:orderId',
        param: 'orderId',
      });
    }
    expect(fake.sent).toHaveLength(0);
    for (const orderId of ['...', 'a.b', '.x', '%2E%2E']) {
      await new OrderRemote().remove({ orderId } as unknown as OrderIdDto);
    }
    expect(fake.sent.map((r) => r.url)).toEqual([
      'http://gw/order-service/orders/...',
      'http://gw/order-service/orders/a.b',
      'http://gw/order-service/orders/.x',
      'http://gw/order-service/orders/%252E%252E',
    ]);
  });
});

class NoteDto {
  @Field('integer') noteId!: number;
  @Field('text') text!: string;
}

class FeedQuery {
  @Field('text | undefined') kind?: string;
  @Header('Last-Event-ID') @Field('text | undefined') lastEventId?: string;
}

@HttpApi('/feeds')
class FeedApi {
  @Get('/orders')
  @EventStream({ id: 'id' })
  @Input(FeedQuery)
  @Output(OrderDto)
  orders(input: FeedQuery): AsyncIterable<OrderDto> {
    return contract(input);
  }
}

@Remote({ baseUrl: 'http://gw/feed-service', timeoutMs: 100 })
class FeedRemote extends FeedApi {}

/**
 * Chunks of an answer, one after another; a chunk `null` breaks the connection there.
 * @yields {Uint8Array} Each chunk.
 */
async function* chunksOf(parts: readonly (string | null)[]): AsyncGenerator<Uint8Array> {
  for (const part of parts) {
    await Promise.resolve();
    if (part === null) {
      throw new HttpClientNetworkError({ method: 'GET', url: 'http://gw/feed-service' });
    }
    yield ENCODER.encode(part);
  }
}

/** A memory provider that answers each connection with the next parts; keeps the requests. */
function feed(connections: (readonly (string | null)[])[]): HttpClientRequest[] {
  const sent: HttpClientRequest[] = [];
  MemoryHttpClientProvider.create()
    .client({ timeoutMs: 100 })
    .handle((request) => {
      sent.push(request);
      return {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
        body: chunksOf(connections.shift() ?? []),
      };
    })
    .attach();
  return sent;
}

async function all<T>(items: AsyncIterable<T>): Promise<T[]> {
  const got: T[] = [];
  for await (const item of items) {
    got.push(item);
  }
  return got;
}

describe('[2.3] event streams', () => {
  it('[2.3.1] reads the events as they come, cast to @Output; comments and other fields are skipped', async () => {
    const sent = feed([
      [
        'retry: 5\n\n: keep-alive\n\nid: 1\ndata: {"id":1,',
        '"title":"a"}\n\nid: 2\r\n',
        'data: {"id":2,"title":"b"}\r\n\r\n',
      ],
    ]);
    const orders = await all(new FeedRemote().orders({ kind: 'new', lastEventId: '0' }));
    expect(orders).toEqual([
      { id: 1, title: 'a' },
      { id: 2, title: 'b' },
    ]);
    expect(orders[0]).toBeInstanceOf(OrderDto);
    expect(sent[0]?.url).toBe('http://gw/feed-service/feeds/orders?kind=new');
    expect(sent[0]?.headers).toMatchObject({ Accept: 'text/event-stream', 'Last-Event-ID': '0' });
  });

  it('[2.3.2] a broken connection connects again with the last id, after the retry of the server', async () => {
    const asked = waits();
    const sent = feed([
      ['retry: 5\n\nid: 1\ndata: {"id":1,"title":"a"}\n\n', null],
      [null],
      ['id: 2\ndata: {"id":2,"title":"b"}\n\n'],
    ]);
    const orders = await all(new FeedRemote().orders({}));
    expect(orders.map((o) => o.id)).toEqual([1, 2]);
    expect(sent.map((r) => r.headers['Last-Event-ID'])).toEqual([undefined, '1', '1']);
    // `retry: 5` is taken as the shortest wait, 1 second, which doubles with each break.
    expect(asked).toEqual([1000, 2000]);
  });

  it('[2.3.3] an error event is thrown as its error; too many breaks in a row give up', async () => {
    const locked = JSON.stringify(new OrderLockedError({ orderId: 7 }).toPublicJSON());
    feed([['id: 1\ndata: {"id":1,"title":"a"}\n\n', `event: error\ndata: ${locked}\n\n`]]);
    const got: unknown[] = [];
    const failed = await testTool.rejectionOf(async () => {
      for await (const order of new FeedRemote().orders({})) {
        got.push(order);
      }
    });
    expect(got).toHaveLength(1);
    expect(failed).toBeInstanceOf(OrderLockedError);
    provider.$testClear('http-client');
    waits();
    feed([['retry: 1\n\n', null], [null], [null], [null], [null], [null], [null]]);
    await expect(all(new FeedRemote().orders({}))).rejects.toBeInstanceOf(HttpClientNetworkError);
  });

  it('[2.3.4] the retry of the server is taken between 1 and 60 seconds, and the wait grows also when events come', async () => {
    const asked = waits();
    const event = (id: number): string =>
      `id: ${String(id)}\ndata: {"id":${String(id)},"title":"a"}\n\n`;
    feed([
      [`retry: 0\n\n${event(1)}`, null],
      [event(2), null],
      [event(3), null],
      [`retry: 3000000000\n\n${event(4)}`, null],
      [event(5)],
    ]);
    const orders = await all(new FeedRemote().orders({}));
    expect(orders.map((o) => o.id)).toEqual([1, 2, 3, 4, 5]);
    expect(asked).toEqual([1000, 2000, 4000, 60_000]);
  });

  it('[2.3.5] a line or an event too large is HttpClientResponseTooLargeError, without connecting again', async () => {
    waits();
    const line = 'x'.repeat(64 * 1024);
    const sent = feed([['data: ', ...Array.from({ length: 17 }, () => line)]]);
    await expect(all(new FeedRemote().orders({}))).rejects.toBeInstanceOf(
      HttpClientResponseTooLargeError,
    );
    expect(sent).toHaveLength(1);
    provider.$testClear('http-client');
    const lines = Array.from({ length: 20 }, () => `data: ${line}\n`);
    feed([lines]);
    await expect(all(new FeedRemote().orders({}))).rejects.toBeInstanceOf(
      HttpClientResponseTooLargeError,
    );
  });

  it('[2.3.6] a long line that comes in many chunks is scanned once', async () => {
    const piece = 'y'.repeat(20);
    const parts = Array.from({ length: 45_000 }, () => piece);
    feed([['data: {"id":1,"title":"', ...parts, '"}\n\n']]);
    const started = performance.now();
    const orders = await all(new FeedRemote().orders({}));
    expect(orders[0]?.title).toHaveLength(900_000);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('[2.3.7] a \\r\\n split between two chunks ends one line, and \\r alone ends a line', async () => {
    feed([
      [
        'id: 1\r',
        '\ndata: {"id":1,',
        '"title":"a"}\r',
        '\r',
        '\nid: 2\rdata: {"id":2,"title":"b"}\r\r',
      ],
    ]);
    const orders = await all(new FeedRemote().orders({}));
    expect(orders.map((o) => o.id)).toEqual([1, 2]);
  });
});

@HttpApi('/versioned')
class VersionedApi {
  @Post()
  @Input(NewOrderDto)
  @Output(OrderDto)
  create(input: NewOrderDto): Promise<OrderDto> {
    return contract(input);
  }

  @Post()
  @Version(2)
  @Input(NewOrderDto)
  @Output(OrderDto)
  createV2(input: NewOrderDto): Promise<OrderDto> {
    return contract(input);
  }

  @Get('/:orderId')
  @Version(2)
  @Input(OrderIdDto)
  @Output(OrderDto)
  oneV2(input: OrderIdDto): Promise<OrderDto> {
    return contract(input);
  }

  @Get('/feed')
  @Version(3)
  @EventStream()
  @Output(OrderDto)
  feed(): AsyncIterable<OrderDto> {
    return contract();
  }
}

@Remote({ baseUrl: 'http://gw/versioned-service', timeoutMs: 100 })
class VersionedRemote extends VersionedApi {}

describe('[2.4] versions', () => {
  it('[2.4.1] a route of version 2 names it in Accept and in the Content-Type of its JSON body; version 1 names none', async () => {
    const fake = attach();
    fake.replies = [
      reply(201, { id: 1, title: 'a' }),
      reply(201, { id: 2, title: 'b' }),
      reply(200, { id: 3, title: 'c' }),
    ];
    const remote = new VersionedRemote();
    await remote.create({ title: 'a' });
    await remote.createV2({ title: 'b' });
    await remote.oneV2({ orderId: 3 });
    expect(fake.sent[0]?.headers).toMatchObject({
      Accept: 'application/json',
      'Content-Type': 'application/json',
    });
    expect(fake.sent[1]?.headers).toMatchObject({
      Accept: 'application/json; version=2',
      'Content-Type': 'application/json; version=2',
    });
    expect(textOf(fake.sent[1])).toBe('{"title":"b"}');
    expect(fake.sent[2]?.headers['Accept']).toBe('application/json; version=2');
    expect(fake.sent[2]?.headers['Content-Type']).toBeUndefined();
  });

  it('[2.4.2] an event stream of version 3 asks for text/event-stream of version 3', async () => {
    const sent = feed([['id: 1\ndata: {"id":1,"title":"a"}\n\n']]);
    await all(new VersionedRemote().feed());
    expect(sent[0]?.headers['Accept']).toBe('text/event-stream; version=3');
  });
});
