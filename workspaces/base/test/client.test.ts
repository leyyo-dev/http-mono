import { afterEach, describe, expect, it } from 'vitest';
import {
  asl,
  config,
  correlation,
  defineAslRules,
  DeveloperError,
  provider,
  type ConfigSource,
  type ProviderFactory,
} from '@leyyo/core';
import {
  HttpClient,
  HttpClientNetworkError,
  HttpClientProvider,
  HttpClientSetup,
  type HttpClientReply,
  type HttpClientRequest,
  type HttpClientSetupOptions,
} from '@leyyo/http';

/** Answers what the test gives it, and keeps the requests. */
class FakeProvider extends HttpClientProvider<undefined> {
  readonly native = undefined;
  readonly sent: HttpClientRequest[] = [];
  answer: (request: HttpClientRequest) => Promise<HttpClientReply> = () =>
    Promise.resolve({ status: 200, headers: {}, body: new Uint8Array() });

  static create(): HttpClientSetup<FakeProvider> {
    const factory: ProviderFactory<FakeProvider, HttpClientSetupOptions> = (o, n) =>
      new FakeProvider(n, o);
    return new HttpClientSetup(undefined, factory);
  }

  protected constructor(name: string | undefined, options: Readonly<HttpClientSetupOptions>) {
    super('fake', name, options.client);
  }

  send(request: HttpClientRequest): Promise<HttpClientReply> {
    this.sent.push(request);
    return this.answer(request);
  }
}

const codeOf = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (e) {
    return e instanceof DeveloperError ? e.code : undefined;
  }
  return undefined;
};

const source = (values: Record<string, string>): ConfigSource => ({
  name: 'test',
  keys: () => Object.keys(values),
  get: (key) => values[key],
});

afterEach(() => {
  provider.$testClear('http-client');
  correlation.$testReset();
  config.$testReset();
});

describe('[1.1] client options', () => {
  it('[1.1.1] baseUrl is an http(s) address without a query', () => {
    expect(codeOf(() => new HttpClient({ baseUrl: 'gateway/orders' }))).toBe(
      'leyyo.http.client.invalid-base-url',
    );
    expect(codeOf(() => new HttpClient({ baseUrl: 'http://gw/orders?a=1' }))).toBe(
      'leyyo.http.client.invalid-base-url',
    );
    expect(new HttpClient({ baseUrl: 'https://gw/orders/' }).baseUrl).toBe('https://gw/orders');
  });

  it('[1.1.2] timeouts and thresholds are positive integers', () => {
    expect(codeOf(() => new HttpClient({ baseUrl: 'http://gw', timeoutMs: 0 }))).toBe(
      'leyyo.http.client.invalid-options',
    );
    expect(
      codeOf(() =>
        FakeProvider.create()
          .client({ durationThreshold: { warnMs: 1.5 } })
          .attach(),
      ),
    ).toBe('leyyo.http.client.invalid-options');
  });

  it('[1.1.3] Authorization and Correlation-Id are never set by hand', () => {
    expect(
      codeOf(() => new HttpClient({ baseUrl: 'http://gw', headers: { authorization: 'x' } })),
    ).toBe('leyyo.http.client.reserved-header');
  });
});

describe('[1.2] requests', () => {
  it('[1.2.1] a request needs a provider and a timeout', async () => {
    const client = new HttpClient({ baseUrl: 'http://gw' });
    await expect(client.get('/a')).rejects.toThrow(DeveloperError);
    FakeProvider.create().attach();
    await expect(client.get('/a')).rejects.toMatchObject({
      code: 'leyyo.http.client.missing-timeout',
    });
  });

  it('[1.2.2] the path is below baseUrl, never an address of its own', async () => {
    const fake = FakeProvider.create().client({ timeoutMs: 100 }).attach();
    const client = new HttpClient({ baseUrl: 'http://gw/orders' });
    await client.get('lines/1');
    expect(fake.sent[0]?.url).toBe('http://gw/orders/lines/1');
    await client.get('');
    expect(fake.sent[1]?.url).toBe('http://gw/orders');
    await expect(client.get('http://other/x')).rejects.toMatchObject({
      code: 'leyyo.http.client.absolute-path',
    });
    await expect(client.get('/a', { headers: { 'Correlation-Id': 'x' } })).rejects.toMatchObject({
      code: 'leyyo.http.client.reserved-header',
    });
  });

  it('[1.2.3] the timeout of the request wins over the client and the provider', async () => {
    const fake = FakeProvider.create().client({ timeoutMs: 100 }).attach();
    await new HttpClient({ baseUrl: 'http://gw' }).get('/a');
    await new HttpClient({ baseUrl: 'http://gw', timeoutMs: 50 }).get('/a');
    await new HttpClient({ baseUrl: 'http://gw', timeoutMs: 50 }).get('/a', { timeoutMs: 20 });
    expect(fake.sent.map((r) => r.timeoutMs)).toEqual([100, 50, 20]);
  });

  it('[1.2.4] anything else a provider throws is a network error', async () => {
    const fake = FakeProvider.create().client({ timeoutMs: 100 }).attach();
    fake.answer = () => Promise.reject(new TypeError('socket hang up'));
    const error: unknown = await new HttpClient({ baseUrl: 'http://gw' })
      .post('/a', { x: 1 })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpClientNetworkError);
    expect((error as HttpClientNetworkError).params).toMatchObject({
      method: 'POST',
      url: 'http://gw/a',
      durationKind: 'expected',
    });
  });

  it('[1.2.5] an unknown error status is a plain HttpError with that status', async () => {
    const fake = FakeProvider.create().client({ timeoutMs: 100 }).attach();
    fake.answer = () => Promise.resolve({ status: 418, headers: {}, body: new Uint8Array() });
    await expect(new HttpClient({ baseUrl: 'http://gw' }).get('/tea')).rejects.toMatchObject({
      name: 'HttpError',
      params: { status: 418 },
    });
  });
});

describe('[1.3] correlation header', () => {
  it('[1.3.1] goes under the name of CORRELATION_HEADER, which is then reserved', async () => {
    config.load({ sources: [source({ CORRELATION_HEADER: 'X-Request-Id' })] });
    const fake = FakeProvider.create().client({ timeoutMs: 100 }).attach();
    const client = new HttpClient({ baseUrl: 'http://gw' });
    await asl.$test({ correlationId: 'run-1' }, async () => {
      await client.get('/a');
      await client.get('/b', { headers: { 'Correlation-Id': 'own' } });
    });
    expect(fake.sent[0]?.headers['X-Request-Id']).toBe('run-1');
    expect(fake.sent[0]?.headers['Correlation-Id']).toBeUndefined();
    expect(fake.sent[1]?.headers['Correlation-Id']).toBe('own');
    expect(
      codeOf(() => new HttpClient({ baseUrl: 'http://gw', headers: { 'x-request-id': 'x' } })),
    ).toBe('leyyo.http.client.reserved-header');
  });

  it('[1.3.2] CORRELATION=off sends none and frees the old name', async () => {
    config.load({ sources: [source({ CORRELATION: 'off' })] });
    const fake = FakeProvider.create().client({ timeoutMs: 100 }).attach();
    const client = new HttpClient({ baseUrl: 'http://gw', headers: { 'Correlation-Id': 'own' } });
    await asl.$test({ correlationId: 'run-2' }, async () => {
      await client.get('/a');
    });
    expect(fake.sent[0]?.headers['Correlation-Id']).toBe('own');
    expect(Object.values(fake.sent[0]?.headers ?? {})).not.toContain('run-2');
  });

  it('[1.3.3] the name given in code wins over the environment', async () => {
    config.load({ sources: [source({ CORRELATION_HEADER: 'X-Request-Id' })] });
    correlation.configure({ header: 'Trace-Id' });
    const fake = FakeProvider.create().client({ timeoutMs: 100 }).attach();
    await asl.$test({ correlationId: 'run-3' }, async () => {
      await new HttpClient({ baseUrl: 'http://gw' }).get('/a');
    });
    expect(fake.sent[0]?.headers['Trace-Id']).toBe('run-3');
    expect(fake.sent[0]?.headers['X-Request-Id']).toBeUndefined();
  });
});

/** A propagated field, as a service declares one. */
const tenant = defineAslRules<{ tenantId: string }>('test.http.Tenant', {
  tenantId: { type: 'text', propagate: true },
});

describe('[1.4] propagation', () => {
  it("[1.4.1] the propagated fields go in the baggage header, after the request's own entries", async () => {
    const fake = FakeProvider.create().client({ timeoutMs: 100 }).attach();
    const client = new HttpClient({ baseUrl: 'http://gw' });
    await asl.$test({}, async () => {
      tenant.set('tenantId', 't-5');
      await client.get('/a');
      await client.get('/b', { headers: { baggage: 'other=1' } });
    });
    expect(fake.sent[0]?.headers['baggage']).toBe('test.http.Tenant.tenantId=%22t-5%22');
    expect(fake.sent[1]?.headers['baggage']).toBe('other=1,test.http.Tenant.tenantId=%22t-5%22');
  });

  it('[1.4.2] a client without the correlation id sends no baggage either, unless asked', async () => {
    const fake = FakeProvider.create().client({ timeoutMs: 100 }).attach();
    await asl.$test({}, async () => {
      tenant.set('tenantId', 't-6');
      await new HttpClient({ baseUrl: 'http://x', shouldSendCorrelationId: false }).get('/a');
      await new HttpClient({
        baseUrl: 'http://x',
        shouldSendCorrelationId: false,
        shouldPropagate: true,
      }).get('/b');
    });
    expect(fake.sent[0]?.headers['baggage']).toBeUndefined();
    expect(fake.sent[1]?.headers['baggage']).toBe('test.http.Tenant.tenantId=%22t-6%22');
  });
});
