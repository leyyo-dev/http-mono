import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  Config,
  ConflictError,
  config,
  container,
  ErrorDef,
  Field,
  Fqn,
  Input,
  Output,
  parseInput,
  provider,
  testResets,
  ValidationError,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { contract, Get, HttpApi, Path, Throws } from '@leyyo/common-http';
import { HttpClientBodyError, Remote, type HttpClientReply } from '@leyyo/http';
import { FakeHttpClientProvider } from '@leyyo/http/testing';

// The samples of the site cards typed-client and errors-across-services: one contract class for
// both sides of a call, and an error class that crosses from the service to its caller.

const FQN = 'velo.orders.OrderLockedError';

// leyyo-sample-start: http#1
@Fqn(FQN)
@ErrorDef({ message: 'Order {{orderId}} is locked' })
export class OrderLockedError extends ConflictError {}
// leyyo-sample-end

@Fqn('velo.orders.OrderId')
export class OrderIdDto {
  @Path()
  @Field('leyyo.core.PlainText')
  orderId!: string;
}

@Fqn('velo.orders.Order')
export class OrderDto {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('number')
  total!: number;
}

@Config('velo.shop.OrdersConfig', { prefix: 'ORDERS' })
export class OrdersConfig {
  @Field('leyyo.core.PlainText')
  baseUrl = 'http://localhost:7101/orders-api';
}

// leyyo-sample-start: http#2
@HttpApi('/orders')
export class OrdersApi {
  @Get('/:orderId')
  @Input(OrderIdDto)
  @Output(OrderDto)
  @Throws(OrderLockedError)
  one(input: OrderIdDto): Promise<OrderDto> {
    return contract(input);
  }
}
// leyyo-sample-end

/** The orders service as the caller sees it: the answer of a route, by the order id. */
function serve(answer: (orderId: string) => HttpClientReply): FakeHttpClientProvider {
  const fake = FakeHttpClientProvider.create().attach();
  fake.answer = (request) => answer(request.url.split('/').at(-1) ?? '');
  return fake;
}

afterEach(async () => {
  provider.$testClear('http-client');
  config.$testReset();
  await testResets.$testRun();
});

describe('a typed client', () => {
  test('[http-t120] a remote extends the contract: its address from config, the answer cast to @Output, a wrong one refused (site card typed-client)', async () => {
    config.load({
      sources: [
        testTool.source({
          ORDERS_BASE_URL: 'https://gw/orders-api',
          HTTP_CLIENT_TIMEOUT_MS: '1000',
        }),
      ],
    });
    const fake = serve((orderId) =>
      FakeHttpClientProvider.reply(200, { id: orderId, total: 1290, note: 'dropped' }),
    );
    // leyyo-sample-start: http#3
    @Remote({ baseUrl: () => config.get(OrdersConfig).baseUrl })
    class OrdersRemote extends OrdersApi {}

    const order = await container.get(OrdersRemote).one({ orderId: 'order-1042' });
    // leyyo-sample-end
    assert.ok(order instanceof OrderDto);
    testMatch.same(order, { id: 'order-1042', total: 1290 });
    testMatch.like(fake.sent[0], { method: 'GET', url: 'https://gw/orders-api/orders/order-1042' });
    provider.$testClear('http-client');
    serve((orderId) => FakeHttpClientProvider.reply(200, { id: orderId, total: 'twelve' }));
    await assert.rejects(
      container.get(OrdersRemote).one({ orderId: 'order-1042' }),
      HttpClientBodyError,
    );
  });
});

describe('errors across services', () => {
  test('[http-t121] the caller gets the class the service threw and catches it by class (site card errors-across-services)', async () => {
    @Remote({ baseUrl: 'https://gw/orders-api', timeoutMs: 1000 })
    class OrdersRemote extends OrdersApi {}

    // The orders service throws; its answer is the public body of the error.
    serve((orderId) => {
      const thrown = new OrderLockedError({ orderId });
      return FakeHttpClientProvider.reply(409, thrown.toPublicJSON());
    });
    const failed = await testTool.rejectionOf(() =>
      new OrdersRemote().one({ orderId: 'order-1042' }),
    );
    assert.ok(failed instanceof OrderLockedError);
    testMatch.like(failed.toPublicJSON(), {
      name: FQN,
      message: 'Order order-1042 is locked',
      params: { orderId: 'order-1042' },
    });
  });
  test('[http-t122] an input the service refuses comes back as a ValidationError with the paths of its items', async () => {
    @Remote({ baseUrl: 'https://gw/orders-api', timeoutMs: 1000 })
    class OrdersRemote extends OrdersApi {}

    // The service's input pipeline refuses the call: a ValidationError is no HTTP class.
    serve(() => {
      const refused = (() => {
        try {
          parseInput({ id: 'o-1', total: 'many' }, OrderDto);
        } catch (e) {
          return e as ValidationError;
        }
        throw new Error('the input was taken');
      })();
      return FakeHttpClientProvider.reply(422, refused.toPublicJSON());
    });
    const failed = await testTool.rejectionOf(() => new OrdersRemote().one({ orderId: 'o' }));
    assert.ok(failed instanceof ValidationError);
    testMatch.same(
      failed.items.map((i) => i.params['path']),
      ['$.total'],
    );
  });
});
