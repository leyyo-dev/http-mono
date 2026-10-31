import { afterEach, describe, expect, it } from 'vitest';
import { DeveloperError, provider, type ProviderFactory } from '@leyyo/core';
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

afterEach(() => {
  provider.$testClear('http-client');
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
