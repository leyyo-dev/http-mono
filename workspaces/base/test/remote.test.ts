import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  asl,
  BadRequestError,
  ConflictError,
  correlation,
  Container,
  Fqn,
  DeveloperError,
  ErrorDef,
  Field,
  Input,
  Output,
  provider,
  ServiceUnavailableError,
  stereotypes,
  UnauthorizedError,
  defineNamespace,
  defineCheck,
  defineInterceptor,
  ForbiddenError,
  Duration,
  Skip,
  Timeout,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { retryTool } from '@leyyo/util-retry';
import { CircuitOpenError, circuits } from '@leyyo/util-circuit';
import { RemoteService } from '@leyyo/util-remote';
import {
  Body,
  contract,
  Cookie,
  Delete,
  EventStream,
  Get,
  Head,
  Header,
  HttpApi,
  HttpList,
  PageQuery,
  Patch,
  RouteDoc,
  Options,
  Path,
  Post,
  Put,
  Throws,
  Upload,
  Version,
  type HttpFile,
} from '@leyyo/common-http';
import {
  HttpClient,
  HttpClientBodyError,
  HttpClientNetworkError,
  HttpClientResponseTooLargeError,
  HttpClientTimeoutError,
  HttpClientUpstreamError,
  Remote,
  Retry,
  type HttpClientReply,
  type HttpClientRequest,
} from '@leyyo/http';
import { MemoryHttpClientProvider } from '@leyyo/http/testing';
import { FakeHttpClientProvider } from '@leyyo/http/testing';

/** The FQN prefix of the errors of this test file. */
const FQN = defineNamespace('test.remote');

const ENCODER = new TextEncoder();
const reply = (status: number, body?: unknown): HttpClientReply =>
  FakeHttpClientProvider.reply(status, body);
const textOf = (request: HttpClientRequest | undefined): string =>
  FakeHttpClientProvider.textOf(request);

@ErrorDef(FQN, { message: 'Order {{orderId}} is locked' })
class OrderLockedError extends ConflictError {}

class OrderDto {
  @Field('leyyo.core.Integer')
  id!: number;
  @Field('leyyo.core.PlainText')
  title!: string;
}

class OrderIdDto {
  @Path()
  @Field('leyyo.core.Integer')
  orderId!: number;
}

class NewOrderDto {
  @Field('leyyo.core.PlainText')
  title!: string;
  @Header('Accept-Language')
  @Field('leyyo.core.PlainText | undefined')
  language?: string;
}

class OrderQuery extends PageQuery {
  @Field('leyyo.core.PlainText | undefined')
  title?: string;
}

class AvatarDto {
  @Path()
  @Field('leyyo.core.Integer')
  orderId!: number;
  @Body()
  @Field('leyyo.core.PlainText')
  caption!: string;
  @Upload()
  @Field('leyyo.http.HttpFile')
  image!: HttpFile;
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

@Remote({ baseUrl: () => 'https://gw/order-service', timeoutMs: 1000 })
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

describe('calls', () => {
  test('[http-t169] path, query and headers go where their sources say; the answer is cast', async () => {
    const fake = attach();
    fake.replies = [reply(200, { id: '7', title: 'seven' })];
    const order = await new OrderRemote().one({ orderId: 7 });
    assert.ok(order instanceof OrderDto);
    testMatch.same(order, { id: 7, title: 'seven' });
    testMatch.like(fake.sent[0], { method: 'GET', url: 'https://gw/order-service/orders/7' });
    fake.replies = [reply(200, { items: [{ id: 1, title: 'a' }], pagination: { total: 1 } })];
    const list = await new OrderRemote().list(
      Object.assign(new OrderQuery(), { limit: 5, title: 'a' }),
    );
    assert.ok(list instanceof HttpList);
    assert.ok(list.items[0] instanceof OrderDto);
    assert.equal(fake.sent[1]?.url, 'https://gw/order-service/orders?limit=5&offset=0&title=a');
  });

  test('[http-t170] the body is JSON of the body fields; a header field is a header', async () => {
    const fake = attach();
    fake.replies = [reply(201, { id: 9, title: 'new' })];
    await new OrderRemote().create({ title: 'new', language: 'tr' });
    assert.equal(fake.sent[0]?.method, 'POST');
    assert.equal(textOf(fake.sent[0]), '{"title":"new"}');
    assert.equal(fake.sent[0].headers['accept-language'], 'tr');
    await assert.doesNotReject(new OrderRemote().remove({ orderId: 3 }));
    testMatch.like(fake.sent[1], {
      method: 'DELETE',
      url: 'https://gw/order-service/orders/3',
    });
    assert.equal(fake.sent[1]?.body, undefined);
  });

  test('[http-t171] files go as a multipart form with the other body fields', async () => {
    const fake = attach();
    const image = new File(['png!'], 'a.png', { type: 'image/png' });
    await new OrderRemote().avatar({ orderId: 2, caption: 'me', image });
    const sent = fake.sent[0];
    assert.equal(sent?.url, 'https://gw/order-service/orders/2/avatar');
    assert.match(sent.headers['Content-Type'] ?? '', /^multipart\/form-data; boundary=/);
    assert.ok(textOf(sent).includes('name="caption"'));
    assert.ok(textOf(sent).includes('filename="a.png"'));
    assert.ok(textOf(sent).includes('png!'));
  });

  test('[http-t172] a method the class writes itself stays; a remote is injectable', async () => {
    attach();
    assert.equal(await new OrderRemote().count(), 42);
    const container = new Container({ classes: [OrderRemote] });
    assert.ok(container.get(OrderRemote) instanceof OrderRemote);
  });

  test('[http-t173] a remote is a remote; the contract it extends stays a contract', () => {
    assert.equal(stereotypes.of(OrderRemote)?.kind, 'remote');
    assert.equal(stereotypes.of(OrderApi)?.kind, 'contract');
  });

  test('[http-t174] cookie fields go as one Cookie header; with a Cookie header field they are refused', async () => {
    class CartDto {
      @Cookie('Session')
      @Field('leyyo.core.PlainText')
      session!: string;
      @Cookie()
      @Field('leyyo.core.PlainText | undefined')
      theme?: string;
    }
    class MixedDto extends CartDto {
      @Header('Cookie')
      @Field('leyyo.core.PlainText')
      raw!: string;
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
    @Remote({ baseUrl: 'https://gw/cart-service', timeoutMs: 100 })
    class CartRemote extends CartApi {}

    const fake = attach();
    await new CartRemote().mine({ session: 'a b;c', theme: 'dark' });
    assert.equal(fake.sent[0]?.headers['Cookie'], 'Session=a%20b%3Bc; theme=dark');
    await new CartRemote().mine({ session: 's1' });
    assert.equal(fake.sent[1]?.headers['Cookie'], 'Session=s1');
    await assert.rejects(
      new CartRemote().mixed({ session: 's', raw: 'x=1' }),
      testMatch.error({
        code: 'leyyo.http.remote.cookie-header',
      }),
    );
  });
});

describe('HEAD and OPTIONS routes', () => {
  class FileQuery {
    @Path()
    @Field('leyyo.core.PlainText')
    name!: string;
    @Field('leyyo.core.PlainText | undefined')
    revision?: string;
    @Header('If-None-Match')
    @Field('leyyo.core.PlainText | undefined')
    tag?: string;
  }

  class FileBodyDto {
    @Path()
    @Field('leyyo.core.PlainText')
    name!: string;
    @Body()
    @Field('leyyo.core.PlainText')
    note!: string;
  }

  class FileOptionsDto {
    @Field('leyyo.core.PlainText')
    kind!: string;
  }

  @HttpApi('/files')
  class FileApi {
    @Head('/:name')
    @Input(FileQuery)
    exists(input: FileQuery): Promise<void> {
      return contract(input);
    }

    @Head('/:name/noted')
    @Input(FileBodyDto)
    noted(input: FileBodyDto): Promise<void> {
      return contract(input);
    }

    @Options('/:name')
    @Input(FileQuery)
    @Output(FileOptionsDto)
    options(input: FileQuery): Promise<FileOptionsDto | undefined> {
      return contract(input);
    }
  }

  @Remote({ baseUrl: 'https://gw/file-service', timeoutMs: 100 })
  class FileRemote extends FileApi {}

  test('[http-t335] a HEAD call sends its input in the path, the query and the headers, never a body, and gives back undefined', async () => {
    const fake = attach();
    fake.replies = [
      { status: 200, headers: { 'content-length': '2048', etag: '"r1"' }, body: new Uint8Array() },
    ];
    const call: Promise<unknown> = new FileRemote().exists({
      name: 'a.txt',
      revision: '3',
      tag: '"r0"',
    });
    const result = await call;
    assert.equal(result, undefined);
    testMatch.like(fake.sent[0], {
      method: 'HEAD',
      url: 'https://gw/file-service/files/a.txt?revision=3',
    });
    assert.equal(fake.sent[0]?.headers['if-none-match'], '"r0"');
    assert.equal(fake.sent[0].body, undefined);
  });

  test('[http-t336] an OPTIONS call sends no body; its answer is decoded with a content type, else undefined', async () => {
    const fake = attach();
    fake.replies = [
      reply(200, { kind: 'text' }),
      { status: 200, headers: { allow: 'GET, HEAD' }, body: ENCODER.encode('GET, HEAD') },
      reply(204),
    ];
    const remote = new FileRemote();
    const decoded = await remote.options({ name: 'a.txt', revision: '3' });
    assert.ok(decoded instanceof FileOptionsDto);
    testMatch.same(decoded, { kind: 'text' });
    testMatch.like(fake.sent[0], {
      method: 'OPTIONS',
      url: 'https://gw/file-service/files/a.txt?revision=3',
    });
    assert.equal(fake.sent[0]?.body, undefined);
    assert.equal(await remote.options({ name: 'a.txt' }), undefined);
    assert.equal(await remote.options({ name: 'a.txt' }), undefined);
  });

  test('[http-t337] a HEAD call whose input has body fields is a developer error, never sent', async () => {
    const fake = attach();
    await assert.rejects(
      new FileRemote().noted({ name: 'a.txt', note: 'x' }),
      testMatch.error({ code: 'leyyo.http.remote.body-not-allowed' }),
    );
    assert.equal(fake.sent.length, 0);
  });
});

describe('route options and errors', () => {
  test('[http-t175] @Timeout and @Duration of the route win over the client', async () => {
    const fake = attach();
    fake.replies = [reply(200, { id: 1, title: 'a' })];
    await new OrderRemote().one({ orderId: 1 });
    assert.equal(fake.sent[0]?.timeoutMs, 50);
    fake.replies = [reply(201, { id: 1, title: 'a' })];
    await new OrderRemote().create({ title: 'a' });
    assert.equal(fake.sent[1]?.timeoutMs, 1000);
  });

  test('[http-t386] on a class they are for every route; the method wins, @Skip(Timeout) goes back to the client', async () => {
    @Remote({ baseUrl: () => 'https://gw', timeoutMs: 1000 })
    @Timeout(70)
    @Duration({ warnMs: 1 })
    class LimitedRemote extends OrderApi {
      @Timeout(30)
      @Duration({ errorMs: 2 })
      override one(input: OrderIdDto): Promise<OrderDto> {
        return contract(input);
      }
      @Skip(Timeout)
      override remove(input: OrderIdDto): Promise<void> {
        return contract(input);
      }
    }
    const fake = attach();
    // Both limits hold on `one`: 1 ms of the class, 2 ms of the method.
    fake.answer = () =>
      new Promise<HttpClientReply>((resolve) => {
        setTimeout(() => {
          resolve(reply(404));
        }, 20);
      });
    const kindOf = async (call: Promise<unknown>): Promise<unknown> => {
      const failed = await testTool.rejectionOf(() => call);
      return (failed as { params: { $internal: Record<string, unknown> } }).params.$internal[
        'durationKind'
      ];
    };
    const remote = new LimitedRemote();
    assert.equal(await kindOf(remote.one({ orderId: 1 })), 'error');
    assert.equal(await kindOf(remote.create({ title: 'a' })), 'warn');
    assert.equal(await kindOf(remote.remove({ orderId: 1 })), 'warn');
    testMatch.same(
      fake.sent.map((r) => r.timeoutMs),
      [30, 70, 1000],
    );
  });

  test('[http-t387] a call over @Timeout fails with the error of the client, not of the core', async () => {
    @Remote({ baseUrl: () => 'https://gw' })
    @Timeout(5)
    class SlowRemote extends OrderApi {}
    const fake = attach();
    fake.answer = (request) =>
      new Promise<HttpClientReply>((_, reject) => {
        setTimeout(() => {
          reject(new HttpClientTimeoutError({ timeoutMs: request.timeoutMs }));
        }, 10);
      });
    await assert.rejects(new SlowRemote().remove({ orderId: 1 }), HttpClientTimeoutError);
  });

  test('[http-t388] a timeout with a part of a millisecond stops where the remote is declared', () => {
    assert.equal(
      testTool.codeOf(() => {
        @Remote({ baseUrl: () => 'https://gw' })
        @Timeout(1.5)
        class PartRemote extends OrderApi {}
        return PartRemote;
      }),
      'leyyo.http.client.invalid-options',
    );
  });

  test('[http-t176] @Retry tries a route again on 502, 503, 504 and failures', async () => {
    const fake = attach();
    fake.replies = [reply(503), reply(503), reply(200, { id: 1, title: 'a' })];
    testMatch.like(await new OrderRemote().one({ orderId: 1 }), { id: 1 });
    assert.equal(fake.sent.length, 3);
    fake.replies = [reply(503), reply(503), reply(503)];
    await assert.rejects(new OrderRemote().one({ orderId: 1 }), ServiceUnavailableError);
    fake.replies = [
      reply(409, new OrderLockedError({ orderId: 1 }).toPublicJSON()),
      reply(200, { id: 1, title: 'a' }),
    ];
    await assert.rejects(new OrderRemote().one({ orderId: 1 }), OrderLockedError);
  });

  test('[http-t177] an answer that does not match @Output is HttpClientBodyError', async () => {
    const fake = attach();
    fake.replies = [reply(200, { id: 'x' })];
    await assert.rejects(new OrderRemote().one({ orderId: 1 }), HttpClientBodyError);
  });

  test('[http-t327] the 502 of an answer that breaks @Output names the field it broke, not its value', async () => {
    const fake = attach();
    // `title` renamed to `name` by the service.
    fake.replies = [reply(200, { id: 1, name: 'secret title' })];
    const error = await testTool.rejectionOf(new OrderRemote().one({ orderId: 1 }));
    assert.ok(error instanceof HttpClientBodyError);
    const mismatches = error.params['mismatches'] as string[] | undefined;
    assert.equal(mismatches?.length, 1);
    assert.match(mismatches[0] ?? '', /^\$\.title: expected /);
    assert.ok(!JSON.stringify(error.params).includes('secret title'));
  });

  test('[http-t178] a missing path value, retry on a POST and a class without routes are refused', async () => {
    attach();
    await assert.rejects(
      new OrderRemote().one({} as OrderIdDto),
      testMatch.error({
        code: 'leyyo.http.remote.missing-path-param',
      }),
    );
    const unsafe = (): unknown => {
      @Remote({ baseUrl: 'https://gw' })
      class Unsafe extends OrderApi {
        @Retry({ times: 1 })
        override create(input: NewOrderDto): Promise<OrderDto> {
          return contract(input);
        }
      }
      return Unsafe;
    };
    assert.throws(unsafe, DeveloperError);
    const empty = (): unknown => {
      @Remote({ baseUrl: 'https://gw' })
      class Empty {}
      return Empty;
    };
    assert.throws(empty, DeveloperError);
    assert.throws(() => Retry({ times: 0 }), DeveloperError);
  });

  test('[http-t326] a contract route with a partial path parameter is refused by @Remote', () => {
    @HttpApi('/files')
    class FileApi {
      @Get('/:name.ext')
      byName(): Promise<void> {
        return contract();
      }
    }
    const remote = (): unknown => {
      @Remote({ baseUrl: 'https://gw' })
      class FileRemote extends FileApi {}
      return FileRemote;
    };
    assert.throws(
      remote,
      testMatch.error({
        code: 'leyyo.http.partial-path-param',
        params: { member: 'byName', parts: [':name.ext'] },
      }),
    );
  });

  test('[http-t179] PUT and PATCH send their body too', async () => {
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
    @Remote({ baseUrl: 'https://gw/notes-service', timeoutMs: 100 })
    class NoteRemote extends NoteApi {}
    const fake = attach();
    await new NoteRemote().save({ noteId: 1, text: 'a' });
    await new NoteRemote().touch({ noteId: 1, text: 'b' });
    testMatch.same(
      fake.sent.map((r) => `${r.method} ${r.url} ${textOf(r)}`),
      [
        'PUT https://gw/notes-service/notes/1 {"text":"a"}',
        'PATCH https://gw/notes-service/notes/1 {"text":"b"}',
      ],
    );
  });

  test('[http-t180] retry of @Remote tries its idempotent routes; @Retry with methods may retry a POST', async () => {
    @Remote({ baseUrl: 'https://gw', timeoutMs: 1000, retry: { times: 1, delayMs: 1 } })
    class RetriedRemote extends OrderApi {
      @Retry({ times: 1, delayMs: 1, methods: ['POST'] })
      override create(input: NewOrderDto): Promise<OrderDto> {
        return contract(input);
      }
    }
    const fake = attach();
    fake.replies = [reply(503), reply(204)];
    await new RetriedRemote().remove({ orderId: 1 });
    testMatch.same(
      fake.sent.map((r) => r.method),
      ['DELETE', 'DELETE'],
    );
    fake.replies = [reply(502), reply(201, { id: 2, title: 'b' })];
    testMatch.like(await new RetriedRemote().create({ title: 'b' }), { id: 2 });
    assert.equal(fake.sent.length, 4);
    fake.replies = [reply(503), reply(204)];
    const image = new File(['png!'], 'a.png', { type: 'image/png' });
    await assert.rejects(
      new RetriedRemote().avatar({ orderId: 1, caption: 'c', image }),
      ServiceUnavailableError,
    );
    assert.equal(fake.sent.length, 5);
  });

  test('[http-t181] @Retry takes the jitter of @leyyo/util-retry and refuses a bad one', () => {
    assert.doesNotThrow(() => Retry({ times: 1, jitter: 'none' }));
    assert.doesNotThrow(() => Retry({ times: 1, jitter: 0.2 }));
    assert.throws(
      () => Retry({ times: 1, jitter: 2 }),
      testMatch.error({ code: 'leyyo.util.retry.invalid-options' }),
    );
  });

  test('[http-t182] a path value . or .. is a bad request, never sent; other dots stay', async () => {
    const fake = attach();
    for (const orderId of ['..', '.']) {
      const failed = await testTool.rejectionOf(() =>
        new OrderRemote().remove({ orderId } as unknown as OrderIdDto),
      );
      assert.ok(failed instanceof BadRequestError);
      testMatch.like(failed.params, {
        path: '/orders/:orderId',
        param: 'orderId',
      });
    }
    assert.equal(fake.sent.length, 0);
    for (const orderId of ['...', 'a.b', '.x', '%2E%2E']) {
      await new OrderRemote().remove({ orderId } as unknown as OrderIdDto);
    }
    testMatch.same(
      fake.sent.map((r) => r.url),
      [
        'https://gw/order-service/orders/...',
        'https://gw/order-service/orders/a.b',
        'https://gw/order-service/orders/.x',
        'https://gw/order-service/orders/%252E%252E',
      ],
    );
  });

  test('[http-t341] a wildcard is sent as the parts of its value, a parameter with a pattern as one part', async () => {
    const fake = attach();
    fake.replies = [reply(200, 'a'), reply(200, 'b')];
    await new ShelfRemote().file({ shelfId: '12', path: '2026/photo one.jpg' });
    await new ShelfRemote().file({ shelfId: '7', path: 'a?b/c#d' });
    testMatch.same(
      fake.sent.map((r) => r.url),
      [
        'https://gw/shelf-service/shelves/12/files/2026/photo%20one.jpg',
        'https://gw/shelf-service/shelves/7/files/a%3Fb/c%23d',
      ],
    );
  });

  test('[http-t342] a value its pattern refuses, a step up or an empty part in a wildcard is a bad request, never sent', async () => {
    const fake = attach();
    for (const input of [
      { shelfId: 'top', path: 'a' },
      { shelfId: '12', path: 'a/../b' },
      { shelfId: '12', path: 'a//b' },
      { shelfId: '12', path: '/a' },
    ]) {
      const failed = await testTool.rejectionOf(() => new ShelfRemote().file(input));
      assert.ok(failed instanceof BadRequestError, JSON.stringify(input));
      assert.equal(failed.params['path'], '/shelves/:shelfId(\\d+)/files/*path');
    }
    assert.equal(fake.sent.length, 0);
  });
});

class ShelfFileDto {
  @Path()
  @Field('leyyo.core.PlainText')
  shelfId!: string;
  @Path()
  @Field('leyyo.core.PlainText')
  path!: string;
}

@HttpApi('/shelves')
class ShelfApi {
  @Get('/:shelfId(\\d+)/files/*path')
  @Input(ShelfFileDto)
  @Output('string')
  file(input: ShelfFileDto): Promise<string> {
    return contract(input);
  }
}

@Remote({ baseUrl: 'https://gw/shelf-service', timeoutMs: 1000 })
class ShelfRemote extends ShelfApi {}

class NoteDto {
  @Field('leyyo.core.Integer')
  noteId!: number;
  @Field('leyyo.core.PlainText')
  text!: string;
}

class FeedQuery {
  @Field('leyyo.core.PlainText | undefined')
  kind?: string;
  @Header('Last-Event-ID')
  @Field('leyyo.core.PlainText | undefined')
  lastEventId?: string;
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

@Remote({ baseUrl: 'https://gw/feed-service', timeoutMs: 100 })
class FeedRemote extends FeedApi {}

/**
 * Chunks of an answer, one after another; a chunk `null` breaks the connection there.
 * @yields {Uint8Array} Each chunk.
 */
async function* chunksOf(parts: readonly (string | null)[]): AsyncGenerator<Uint8Array> {
  for (const part of parts) {
    await Promise.resolve();
    if (part === null) {
      throw new HttpClientNetworkError({ method: 'GET', url: 'https://gw/feed-service' });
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

describe('event streams', () => {
  test('[http-t183] reads the events as they come, cast to @Output; comments and other fields are skipped', async () => {
    const sent = feed([
      [
        'retry: 5\n\n: keep-alive\n\nid: 1\ndata: {"id":1,',
        '"title":"a"}\n\nid: 2\r\n',
        'data: {"id":2,"title":"b"}\r\n\r\n',
      ],
    ]);
    const orders = await all(new FeedRemote().orders({ kind: 'new', lastEventId: '0' }));
    testMatch.same(orders, [
      { id: 1, title: 'a' },
      { id: 2, title: 'b' },
    ]);
    assert.ok(orders[0] instanceof OrderDto);
    assert.equal(sent[0]?.url, 'https://gw/feed-service/feeds/orders?kind=new');
    testMatch.like(sent[0].headers, { Accept: 'text/event-stream', 'Last-Event-ID': '0' });
  });

  test('[http-t184] a broken connection connects again with the last id, after the retry of the server', async () => {
    const asked = waits();
    const sent = feed([
      ['retry: 5\n\nid: 1\ndata: {"id":1,"title":"a"}\n\n', null],
      [null],
      ['id: 2\ndata: {"id":2,"title":"b"}\n\n'],
    ]);
    const orders = await all(new FeedRemote().orders({}));
    testMatch.same(
      orders.map((o) => o.id),
      [1, 2],
    );
    testMatch.same(
      sent.map((r) => r.headers['Last-Event-ID']),
      [undefined, '1', '1'],
    );
    // `retry: 5` is taken as the shortest wait, 1 second, which doubles with each break.
    testMatch.same(asked, [1000, 2000]);
  });

  test('[http-t185] an error event is thrown as its error; too many breaks in a row give up', async () => {
    const locked = JSON.stringify(new OrderLockedError({ orderId: 7 }).toPublicJSON());
    feed([['id: 1\ndata: {"id":1,"title":"a"}\n\n', `event: error\ndata: ${locked}\n\n`]]);
    const got: unknown[] = [];
    const failed = await testTool.rejectionOf(async () => {
      for await (const order of new FeedRemote().orders({})) {
        got.push(order);
      }
    });
    assert.equal(got.length, 1);
    assert.ok(failed instanceof OrderLockedError);
    provider.$testClear('http-client');
    waits();
    feed([['retry: 1\n\n', null], [null], [null], [null], [null], [null], [null]]);
    await assert.rejects(all(new FeedRemote().orders({})), HttpClientNetworkError);
  });

  test('[http-t186] the retry of the server is taken between 1 and 60 seconds, and the wait grows also when events come', async () => {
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
    testMatch.same(
      orders.map((o) => o.id),
      [1, 2, 3, 4, 5],
    );
    testMatch.same(asked, [1000, 2000, 4000, 60_000]);
  });

  test('[http-t187] a line or an event too large is HttpClientResponseTooLargeError, without connecting again', async () => {
    waits();
    const line = 'x'.repeat(64 * 1024);
    const sent = feed([['data: ', ...Array.from({ length: 17 }, () => line)]]);
    await assert.rejects(all(new FeedRemote().orders({})), HttpClientResponseTooLargeError);
    assert.equal(sent.length, 1);
    provider.$testClear('http-client');
    const lines = Array.from({ length: 20 }, () => `data: ${line}\n`);
    feed([lines]);
    await assert.rejects(all(new FeedRemote().orders({})), HttpClientResponseTooLargeError);
  });

  test('[http-t188] a long line that comes in many chunks is scanned once', async () => {
    const piece = 'y'.repeat(20);
    const parts = Array.from({ length: 45_000 }, () => piece);
    feed([['data: {"id":1,"title":"', ...parts, '"}\n\n']]);
    const started = performance.now();
    const orders = await all(new FeedRemote().orders({}));
    assert.equal(orders[0]?.title.length, 900_000);
    assert.ok(performance.now() - started < 1000);
  });

  test('[http-t189] a \\r\\n split between two chunks ends one line, and \\r alone ends a line', async () => {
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
    testMatch.same(
      orders.map((o) => o.id),
      [1, 2],
    );
  });

  test('[http-t190] a stream silent for streamIdleTimeoutMs connects again with the last id', async () => {
    const asked = waits();
    const sent: HttpClientRequest[] = [];
    /** One event; then, on the first connection, nothing until the request is ended. */
    async function* events(request: HttpClientRequest, id: number): AsyncGenerator<Uint8Array> {
      yield ENCODER.encode(`id: ${String(id)}\ndata: {"id":${String(id)},"title":"a"}\n\n`);
      if (id === 1) {
        await new Promise((resolve) => {
          request.signal?.addEventListener('abort', resolve);
        });
      }
    }
    MemoryHttpClientProvider.create()
      .client({ timeoutMs: 100, streamIdleTimeoutMs: 30 })
      .handle((request) => {
        sent.push(request);
        return {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
          body: events(request, sent.length),
        };
      })
      .attach();
    const orders = await all(new FeedRemote().orders({}));
    testMatch.same(
      orders.map((o) => o.id),
      [1, 2],
    );
    testMatch.same(
      sent.map((r) => r.headers['Last-Event-ID']),
      [undefined, '1'],
    );
    assert.equal(asked.length, 1);
    assert.equal(sent[0]?.signal?.aborted, true);
  });

  test('[http-t191] data that is not JSON, or an error event that is not a public error, is HttpClientBodyError, without connecting again', async () => {
    const asked = waits();
    const bodies = [
      'data: {"id":1,\n\n',
      'event: error\ndata: not json\n\n',
      'event: error\ndata: {"message":"boom"}\n\n',
      'event: error\ndata: null\n\n',
    ];
    for (const body of bodies) {
      provider.$testClear('http-client');
      const sent = feed([[body]]);
      const failed = await testTool.rejectionOf(() => all(new FeedRemote().orders({})));
      assert.ok(failed instanceof HttpClientBodyError, body);
      assert.equal(sent.length, 1);
    }
    assert.equal(asked.length, 0);
  });

  test('[http-t192] the params of an error event lose the keys every object has (__proto__, constructor, prototype), at any depth', async () => {
    const data =
      '{"name":"OrderLockedError","message":"locked","params":{"orderId":7,"__proto__":{"isPolluted":true},"constructor":{"prototype":{"isPolluted":true}},"detail":{"prototype":1,"reason":"busy","list":[{"__proto__":{"isPolluted":true},"at":1}]}}}';
    feed([[`event: error\ndata: ${data}\n\n`]]);
    const failed = await testTool.rejectionOf(() => all(new FeedRemote().orders({})));
    assert.ok(failed instanceof OrderLockedError);
    assert.equal(failed.params['orderId'], 7);
    assert.equal(Object.hasOwn(failed.params, '__proto__'), false);
    assert.equal(Object.hasOwn(failed.params, 'constructor'), false);
    testMatch.same(failed.params['detail'], { reason: 'busy', list: [{ at: 1 }] });
    assert.equal(({} as { isPolluted?: boolean }).isPolluted, undefined);
  });
});

@HttpApi('/searches')
class SearchFeedApi {
  @Post('/orders')
  @EventStream({ id: 'id' })
  @Input(FeedQuery)
  @Output(OrderDto)
  orders(input: FeedQuery): AsyncIterable<OrderDto> {
    return contract(input);
  }

  @Post('/safe-orders')
  @EventStream({ id: 'id' })
  @Retry({ times: 2, delayMs: 1, methods: ['POST'] })
  @Input(FeedQuery)
  @Output(OrderDto)
  safeOrders(input: FeedQuery): AsyncIterable<OrderDto> {
    return contract(input);
  }
}

@Remote({ baseUrl: 'https://gw/feed-service', timeoutMs: 100 })
class SearchFeedRemote extends SearchFeedApi {}

describe('event streams that change something', () => {
  test('[http-t271] a POST event stream whose connection breaks is not sent again; a GET one connects again', async () => {
    waits();
    const posted = feed([['id: 1\ndata: {"id":1,"title":"a"}\n\n', null], [null]]);
    const got: unknown[] = [];
    await assert.rejects(async () => {
      for await (const order of new SearchFeedRemote().orders({})) {
        got.push(order);
      }
    }, HttpClientNetworkError);
    assert.equal(got.length, 1);
    testMatch.same(
      posted.map((r) => r.method),
      ['POST'],
    );
    provider.$testClear('http-client');
    const sent = feed([
      ['id: 1\ndata: {"id":1,"title":"a"}\n\n', null],
      ['id: 2\ndata: {"id":2,"title":"b"}\n\n'],
    ]);
    testMatch.same(
      (await all(new FeedRemote().orders({}))).map((o) => o.id),
      [1, 2],
    );
    testMatch.same(
      sent.map((r) => r.method),
      ['GET', 'GET'],
    );
  });

  test('[http-t272] a POST event stream whose @Retry names POST connects again with the last id', async () => {
    waits();
    const sent = feed([
      ['id: 1\ndata: {"id":1,"title":"a"}\n\n', null],
      ['id: 2\ndata: {"id":2,"title":"b"}\n\n'],
    ]);
    testMatch.same(
      (await all(new SearchFeedRemote().safeOrders({}))).map((o) => o.id),
      [1, 2],
    );
    testMatch.same(
      sent.map((r) => [r.method, r.headers['Last-Event-ID']]),
      [
        ['POST', undefined],
        ['POST', '1'],
      ],
    );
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

  @Patch('/merged')
  @RouteDoc({ bodyMediaTypes: ['application/merge-patch+json', 'application/json'] })
  @Input(NewOrderDto)
  @Output(OrderDto)
  merge(input: NewOrderDto): Promise<OrderDto> {
    return contract(input);
  }

  @Patch('/merged')
  @Version(2)
  @RouteDoc({ bodyMediaTypes: ['application/merge-patch+json'] })
  @Input(NewOrderDto)
  @Output(OrderDto)
  mergeV2(input: NewOrderDto): Promise<OrderDto> {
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

@Remote({ baseUrl: 'https://gw/versioned-service', timeoutMs: 100 })
class VersionedRemote extends VersionedApi {}

describe('versions', () => {
  test('[http-t193] a route of version 2 names it in Accept and in the Content-Type of its JSON body; version 1 names none', async () => {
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
    testMatch.like(fake.sent[0]?.headers, {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    });
    testMatch.like(fake.sent[1]?.headers, {
      Accept: 'application/json; version=2',
      'Content-Type': 'application/json; version=2',
    });
    assert.equal(textOf(fake.sent[1]), '{"title":"b"}');
    assert.equal(fake.sent[2]?.headers['Accept'], 'application/json; version=2');
    assert.equal(fake.sent[2].headers['Content-Type'], undefined);
  });

  test('[http-t331] a route with bodyMediaTypes sends its JSON body in the first of them, versioned from version 2', async () => {
    const fake = attach();
    fake.replies = [reply(200, { id: 1, title: 'a' }), reply(200, { id: 2, title: 'b' })];
    const remote = new VersionedRemote();
    await remote.merge({ title: 'a' });
    await remote.mergeV2({ title: 'b' });
    assert.equal(fake.sent[0]?.headers['Content-Type'], 'application/merge-patch+json');
    assert.equal(fake.sent[0].headers['Accept'], 'application/json');
    testMatch.like(fake.sent[1]?.headers, {
      Accept: 'application/json; version=2',
      'Content-Type': 'application/merge-patch+json; version=2',
    });
  });

  test('[http-t194] an event stream of version 3 asks for text/event-stream of version 3', async () => {
    const sent = feed([['id: 1\ndata: {"id":1,"title":"a"}\n\n']]);
    await all(new VersionedRemote().feed());
    assert.equal(sent[0]?.headers['Accept'], 'text/event-stream; version=3');
  });
});

@Fqn('velo.orders.OrderService')
@RemoteService({
  baseUrl: () => 'https://gw/order-service',
  token: () => 'service-token',
  timeoutMs: 2000,
  circuit: { windowSize: 2, minimumCalls: 2, openMs: 60_000 },
})
class OrderService {}

@Remote(OrderService)
class OrderServiceRemote extends OrderApi {}

describe('remote services', () => {
  test('[http-t195] @Remote(Service) sends to the address of the service with its token', async () => {
    const fake = attach();
    fake.replies = [reply(200, { id: 1, title: 'a' })];
    await new OrderServiceRemote().one({ orderId: 1 });
    assert.equal(fake.sent[0]?.url, 'https://gw/order-service/orders/1');
    assert.equal(fake.sent[0].headers['Authorization'], 'Bearer service-token');
    assert.equal(fake.sent[0].timeoutMs, 2000);
  });

  test('[http-t196] a client of the service shares its circuit, named after its FQN', async () => {
    const fake = attach();
    fake.answer = () => reply(503);
    const client = new HttpClient({ service: OrderService });
    await assert.rejects(client.get('/orders/1'), ServiceUnavailableError);
    await assert.rejects(new OrderServiceRemote().one({ orderId: 1 }), ServiceUnavailableError);
    await assert.rejects(client.get('/orders/1'), CircuitOpenError);
    assert.equal(circuits.of('velo.orders.OrderService').state, 'open');
    circuits.$testReset();
  });

  test('[http-t197] the options of the client win over the service, and its own auth drops the service token', async () => {
    const fake = attach();
    const client = new HttpClient({
      service: OrderService,
      baseUrl: 'https://other/order-service',
      timeoutMs: 500,
      basicAuth: { user: 'u', password: 'p' },
    });
    await client.get('/orders');
    assert.equal(fake.sent[0]?.url, 'https://other/order-service/orders');
    assert.equal(fake.sent[0].timeoutMs, 500);
    assert.ok(fake.sent[0].headers['Authorization']?.startsWith('Basic '));
  });

  test('[http-t198] a client without baseUrl or a service, or a service without an address, is a developer error', () => {
    @RemoteService({ timeoutMs: 1000 })
    class NowhereService {}
    for (const make of [
      () => new HttpClient({}),
      () => new HttpClient({ service: NowhereService }),
      () => {
        @Remote(NowhereService)
        class NowhereRemote extends OrderApi {}
        return NowhereRemote;
      },
    ]) {
      const error = testTool.errorOf(make);
      assert.ok(error instanceof DeveloperError);
      assert.equal(error.code, 'leyyo.http.client.missing-base-url');
    }
  });

  test('[http-t199] a class without @RemoteService is refused', () => {
    class NoService {
      readonly isPlain = true;
    }
    const error = testTool.errorOf(() => new HttpClient({ service: NoService }));
    assert.equal((error as DeveloperError).code, 'leyyo.util.remote.not-a-service');
  });
});

@Remote({ baseUrl: 'https://vendor/feed-service', timeoutMs: 100, audience: 'external' })
class VendorFeedRemote extends FeedApi {}

@Remote({ baseUrl: 'https://gw/feed-service', timeoutMs: 100, shouldPassAuthErrors: false })
class GuardedFeedRemote extends FeedApi {}

describe('remote safety', () => {
  test('[http-t298] a path value is encoded: one with ? or # stays one segment, one with ../ is a bad request; nothing leaves the route', async () => {
    const fake = attach();
    for (const orderId of ['../../iam-service/admin', '..\\..\\iam-service']) {
      await assert.rejects(
        new OrderRemote().remove({ orderId } as unknown as OrderIdDto),
        BadRequestError,
      );
    }
    assert.equal(fake.sent.length, 0);
    for (const orderId of ['42?role=admin', 'a#b', '..%2f..%2fiam-service']) {
      await new OrderRemote().remove({ orderId } as unknown as OrderIdDto);
    }
    testMatch.same(
      fake.sent.map((r) => r.url),
      [
        'https://gw/order-service/orders/42%3Frole%3Dadmin',
        'https://gw/order-service/orders/a%23b',
        'https://gw/order-service/orders/..%252f..%252fiam-service',
      ],
    );
  });

  test('[http-t300] a @Header field whose value cannot be sent is a bad request, never sent', async () => {
    const fake = attach();
    for (const language of ['tr\r\nX-Injected: 1', 'Zoë 😀']) {
      await assert.rejects(new OrderRemote().create({ title: 'a', language }), BadRequestError);
    }
    assert.equal(fake.sent.length, 0);
  });

  test('[http-t306] a @Remote is internal by default: it sends the correlation id and revives the errors of its service', async () => {
    const fake = attach();
    fake.answer = () => reply(409, new OrderLockedError({ orderId: 7 }).toPublicJSON());
    const name = correlation.header ?? 'Correlation-Id';
    const failed = await asl.$test({ correlationId: 'run-r' }, () =>
      testTool.rejectionOf(() => new OrderRemote().remove({ orderId: 7 })),
    );
    assert.ok(failed instanceof OrderLockedError);
    assert.equal(fake.sent[0]?.headers[name], 'run-r');
  });

  test('[http-t299] an error event is revived only for an internal client and a known class with an error status; a 401 or 403 only when passed on', async () => {
    const event = (body: unknown): string => `event: error\ndata: ${JSON.stringify(body)}\n\n`;
    const locked = new OrderLockedError({ orderId: 7 }).toPublicJSON();
    const unauthorized = new UnauthorizedError().toPublicJSON();
    feed([[event(locked)]]);
    await assert.rejects(all(new FeedRemote().orders({})), OrderLockedError);
    provider.$testClear('http-client');
    feed([[event(unauthorized)]]);
    await assert.rejects(all(new FeedRemote().orders({})), UnauthorizedError);
    provider.$testClear('http-client');
    feed([[event(unauthorized)]]);
    const hidden = await testTool.rejectionOf(() => all(new GuardedFeedRemote().orders({})));
    assert.ok(hidden instanceof HttpClientUpstreamError);
    assert.equal(hidden.params['status'], 401);
    // A class unknown here, or one without an error status, is not trusted.
    for (const body of [
      { name: 'StrangerError', message: 'a stranger', params: {} },
      new DeveloperError('test.remote.fake', 'a developer error of the remote').toPublicJSON(),
    ]) {
      provider.$testClear('http-client');
      feed([[event(body)]]);
      await assert.rejects(all(new FeedRemote().orders({})), HttpClientUpstreamError);
    }
    provider.$testClear('http-client');
    feed([[event(locked)]]);
    const external = await testTool.rejectionOf(() => all(new VendorFeedRemote().orders({})));
    assert.ok(external instanceof HttpClientUpstreamError);
    testMatch.like(external.sensitive['body'], { name: locked.name });
  });
});

describe('middleware of the http-client context', () => {
  const steps: string[] = [];
  const traceDef = defineInterceptor<string>({
    fqn: 'remote-test.Trace',
    contexts: ['http-client'],
    repeat: 'multiple',
  });
  const Trace = traceDef.factory((label: string) => traceDef.decorate(label));
  traceDef.setCallback(async (ctx, label, call) => {
    steps.push(`> ${label} ${ctx.member} ${JSON.stringify(ctx.input)}`);
    try {
      return await call();
    } catch (e) {
      steps.push(`! ${label} ${(e as Error).name}`);
      throw e;
    } finally {
      steps.push(`< ${label}`);
    }
  });
  const denyDef = defineCheck({
    fqn: 'remote-test.Deny',
    contexts: ['http-client'],
    failure: ForbiddenError,
  });
  const Deny = denyDef.factory(() => denyDef.decorate());
  denyDef.setCallback(() => false);

  @Remote({ baseUrl: 'https://gw/order-service', timeoutMs: 100 })
  @Trace('remote')
  class TracedOrderRemote extends OrderApi {
    @Deny()
    override remove(input: OrderIdDto): Promise<void> {
      return contract(input);
    }
  }

  test('[http-t329] the interceptors and checks of the class and the method run around a call, as of a handler', async () => {
    const fake = attach();
    fake.replies = [reply(200, { id: 1, title: 'a' }), reply(500)];
    steps.length = 0;
    const order = await new TracedOrderRemote().one({ orderId: 1 });
    assert.equal(order.title, 'a');
    testMatch.same(steps, ['> remote one {"orderId":1}', '< remote']);
    steps.length = 0;
    await assert.rejects(new TracedOrderRemote().count());
    testMatch.same(steps, ['> remote count undefined', '! remote InternalServerError', '< remote']);
    const sent = fake.sent.length;
    steps.length = 0;
    await assert.rejects(new TracedOrderRemote().remove({ orderId: 1 }), ForbiddenError);
    assert.equal(fake.sent.length, sent);
    testMatch.same(steps, []);
  });
});
