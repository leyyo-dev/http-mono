import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  asl,
  BadRequestError,
  config,
  correlation,
  defineAslRules,
  DeveloperError,
  provider,
  ServiceUnavailableError,
} from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import {
  DEFAULT_MAX_RESPONSE_BYTES,
  HttpClient,
  HttpClientCanceledError,
  HttpClientNetworkError,
  HttpClientResponseTooLargeError,
  type HttpClientReply,
} from '@leyyo/http';
import { FakeHttpClientProvider } from '@leyyo/http/testing';

afterEach(() => {
  provider.$testClear('http-client');
  correlation.$testReset();
  config.$testReset();
});

describe('[1.1] client options', () => {
  it('[1.1.1] baseUrl is an http(s) address without a query', () => {
    expect(testTool.codeOf(() => new HttpClient({ baseUrl: 'gateway/orders' }))).toBe(
      'leyyo.http.client.invalid-base-url',
    );
    expect(testTool.codeOf(() => new HttpClient({ baseUrl: 'http://gw/orders?a=1' }))).toBe(
      'leyyo.http.client.invalid-base-url',
    );
    expect(new HttpClient({ baseUrl: 'https://gw/orders/' }).baseUrl).toBe('https://gw/orders');
  });

  it('[1.1.2] timeouts and thresholds are positive integers', () => {
    expect(testTool.codeOf(() => new HttpClient({ baseUrl: 'http://gw', timeoutMs: 0 }))).toBe(
      'leyyo.http.client.invalid-options',
    );
    expect(
      testTool.codeOf(() =>
        FakeHttpClientProvider.create()
          .client({ durationThreshold: { warnMs: 1.5 } })
          .attach(),
      ),
    ).toBe('leyyo.http.client.invalid-options');
  });

  it('[1.1.3] Authorization and Correlation-Id are never set by hand', () => {
    expect(
      testTool.codeOf(
        () => new HttpClient({ baseUrl: 'http://gw', headers: { authorization: 'x' } }),
      ),
    ).toBe('leyyo.http.client.reserved-header');
  });

  it('[1.1.4] a baseUrl with credentials is refused, without showing them', () => {
    for (const baseUrl of [
      'http://user:s3cret@gw/orders',
      'https://s3cret@gw',
      'http://u:s3cret@gw?a',
    ]) {
      const error = testTool.errorOf(() => new HttpClient({ baseUrl }));
      expect(error).toBeInstanceOf(DeveloperError);
      expect((error as DeveloperError).code).toBe('leyyo.http.client.credentials-in-base-url');
      expect(
        JSON.stringify({ ...(error as DeveloperError).params, m: String(error) }),
      ).not.toContain('s3cret');
    }
  });
});

describe('[1.2] requests', () => {
  it('[1.2.1] a request needs a provider and a timeout', async () => {
    const client = new HttpClient({ baseUrl: 'http://gw' });
    await expect(client.get('/a')).rejects.toThrow(DeveloperError);
    FakeHttpClientProvider.create().attach();
    await expect(client.get('/a')).rejects.toMatchObject({
      code: 'leyyo.http.client.missing-timeout',
    });
  });

  it('[1.2.2] the path is below baseUrl, never an address of its own', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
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
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    await new HttpClient({ baseUrl: 'http://gw' }).get('/a');
    await new HttpClient({ baseUrl: 'http://gw', timeoutMs: 50 }).get('/a');
    await new HttpClient({ baseUrl: 'http://gw', timeoutMs: 50 }).get('/a', { timeoutMs: 20 });
    expect(fake.sent.map((r) => r.timeoutMs)).toEqual([100, 50, 20]);
  });

  it('[1.2.4] anything else a provider throws is a network error', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    fake.answer = () => Promise.reject(new TypeError('socket hang up'));
    const error: unknown = await testTool.rejectionOf(
      new HttpClient({ baseUrl: 'http://gw' }).post('/a', { x: 1 }),
    );
    expect(error).toBeInstanceOf(HttpClientNetworkError);
    expect((error as HttpClientNetworkError).params).toMatchObject({
      method: 'POST',
      url: 'http://gw/a',
      durationKind: 'expected',
    });
  });

  it('[1.2.5] an unknown error status is a plain HttpError with that status', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    fake.answer = () => Promise.resolve({ status: 418, headers: {}, body: new Uint8Array() });
    await expect(new HttpClient({ baseUrl: 'http://gw' }).get('/tea')).rejects.toMatchObject({
      name: 'HttpError',
      params: { status: 418 },
    });
  });

  it('[1.2.6] the url of an error never carries the query, whatever the provider put', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const client = new HttpClient({ baseUrl: 'http://gw' });
    const query = { token: 's3cret' };
    fake.answer = () => Promise.resolve({ status: 404, headers: {}, body: new Uint8Array() });
    const missing: unknown = await testTool.rejectionOf(client.get('/a', { query }));
    expect((missing as HttpClientNetworkError).params['url']).toBe('http://gw/a');
    fake.answer = (r) => Promise.reject(new HttpClientNetworkError({ method: 'GET', url: r.url }));
    const failed: unknown = await testTool.rejectionOf(client.get('/a', { query }));
    expect(fake.sent[1]?.url).toBe('http://gw/a?token=s3cret');
    expect((failed as HttpClientNetworkError).params['url']).toBe('http://gw/a');
  });
});

describe('[1.3] correlation header', () => {
  it('[1.3.1] goes under the name of CORRELATION_HEADER, which is then reserved', async () => {
    config.load({ sources: [testTool.source({ CORRELATION_HEADER: 'X-Request-Id' })] });
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const client = new HttpClient({ baseUrl: 'http://gw' });
    await asl.$test({ correlationId: 'run-1' }, async () => {
      await client.get('/a');
      await client.get('/b', { headers: { 'Correlation-Id': 'own' } });
    });
    expect(fake.sent[0]?.headers['X-Request-Id']).toBe('run-1');
    expect(fake.sent[0]?.headers['Correlation-Id']).toBeUndefined();
    expect(fake.sent[1]?.headers['Correlation-Id']).toBe('own');
    expect(
      testTool.codeOf(
        () => new HttpClient({ baseUrl: 'http://gw', headers: { 'x-request-id': 'x' } }),
      ),
    ).toBe('leyyo.http.client.reserved-header');
  });

  it('[1.3.2] CORRELATION=off sends none and frees the old name', async () => {
    config.load({ sources: [testTool.source({ CORRELATION: 'off' })] });
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const client = new HttpClient({ baseUrl: 'http://gw', headers: { 'Correlation-Id': 'own' } });
    await asl.$test({ correlationId: 'run-2' }, async () => {
      await client.get('/a');
    });
    expect(fake.sent[0]?.headers['Correlation-Id']).toBe('own');
    expect(Object.values(fake.sent[0]?.headers ?? {})).not.toContain('run-2');
  });

  it('[1.3.3] the name given in code wins over the environment', async () => {
    config.load({ sources: [testTool.source({ CORRELATION_HEADER: 'X-Request-Id' })] });
    correlation.configure({ header: 'Trace-Id' });
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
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
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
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
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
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

describe('[1.5] basic authentication', () => {
  it('[1.5.1] basicAuth sends Authorization: Basic of user:password in UTF-8', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    await new HttpClient({
      baseUrl: 'http://druid',
      basicAuth: { user: 'admin', password: 'pässword' },
    }).get('/a');
    expect(fake.sent[0]?.headers['Authorization']).toBe(
      `Basic ${Buffer.from('admin:pässword', 'utf8').toString('base64')}`,
    );
  });

  it('[1.5.2] a function is read for every request; undefined sends none', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    let calls = 0;
    const client = new HttpClient({
      baseUrl: 'http://pinot',
      basicAuth: () => {
        calls++;
        return Promise.resolve(calls === 1 ? { user: 'u', password: 'p' } : undefined);
      },
    });
    await client.get('/a');
    await client.get('/b');
    expect(calls).toBe(2);
    expect(fake.sent[0]?.headers['Authorization']).toBe('Basic dTpw');
    expect(fake.sent[1]?.headers['Authorization']).toBeUndefined();
  });

  it('[1.5.3] shouldSendToken: false leaves the credentials out', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const credentials = { user: 'u', password: 'p' };
    await new HttpClient({ baseUrl: 'http://x', basicAuth: credentials }).get('/a', {
      shouldSendToken: false,
    });
    await new HttpClient({
      baseUrl: 'http://x',
      basicAuth: credentials,
      shouldSendToken: false,
    }).get('/b');
    expect(fake.sent[0]?.headers['Authorization']).toBeUndefined();
    expect(fake.sent[1]?.headers['Authorization']).toBeUndefined();
  });

  it('[1.5.4] tokenProvider with basicAuth, or a user with a colon, is a developer error', async () => {
    expect(
      testTool.codeOf(
        () =>
          new HttpClient({
            baseUrl: 'http://x',
            tokenProvider: () => 't',
            basicAuth: { user: 'u', password: 'p' },
          }),
      ),
    ).toBe('leyyo.http.client.conflicting-auth');
    expect(
      testTool.codeOf(
        () => new HttpClient({ baseUrl: 'http://x', basicAuth: { user: 'a:b', password: 'p' } }),
      ),
    ).toBe('leyyo.http.client.invalid-basic-auth');
    FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    await expect(
      new HttpClient({
        baseUrl: 'http://x',
        basicAuth: () => ({ user: 'a:b', password: 'p' }),
      }).get('/a'),
    ).rejects.toMatchObject({ code: 'leyyo.http.client.invalid-basic-auth' });
  });

  it('[1.5.5] Authorization stays reserved with basicAuth', () => {
    expect(
      testTool.codeOf(
        () =>
          new HttpClient({
            baseUrl: 'http://x',
            basicAuth: { user: 'u', password: 'p' },
            headers: { Authorization: 'Basic x' },
          }),
      ),
    ).toBe('leyyo.http.client.reserved-header');
  });
});

describe('[1.6] retries', () => {
  const status = (code: number, headers: Record<string, string> = {}): HttpClientReply => ({
    status: code,
    headers,
    body: new Uint8Array(),
  });
  /** Answers the replies in turn, then 200; a reply that is an error is thrown. */
  const answers = (fake: FakeHttpClientProvider, replies: (HttpClientReply | Error)[]): void => {
    fake.answer = () => {
      const next = replies.shift() ?? status(200);
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    };
  };

  it('[1.6.1] retry of the client tries GET, PUT, DELETE again on 502, 503, 504 and failures; POST goes once', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const client = new HttpClient({ baseUrl: 'http://gw', retry: { times: 3, delayMs: 1 } });
    answers(fake, [status(502), new TypeError('socket hang up'), status(504)]);
    expect((await client.get('/a')).status).toBe(200);
    expect(fake.sent).toHaveLength(4);
    answers(fake, [status(503)]);
    await client.put('/a', { x: 1 });
    expect(fake.sent).toHaveLength(6);
    answers(fake, [status(503)]);
    await expect(client.post('/a', { x: 1 })).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(fake.sent).toHaveLength(7);
    answers(fake, [status(503), status(503), status(503), status(503)]);
    await expect(client.delete('/a')).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(fake.sent).toHaveLength(11);
  });

  it('[1.6.2] retry of the request wins over the client; false sends once', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const client = new HttpClient({ baseUrl: 'http://gw' });
    answers(fake, [status(503)]);
    await client.get('/a', { retry: { times: 1, delayMs: 1 } });
    expect(fake.sent).toHaveLength(2);
    const retried = new HttpClient({ baseUrl: 'http://gw', retry: { times: 2, delayMs: 1 } });
    answers(fake, [status(503)]);
    await expect(retried.get('/a', { retry: false })).rejects.toBeInstanceOf(
      ServiceUnavailableError,
    );
    expect(fake.sent).toHaveLength(3);
  });

  it('[1.6.3] a retry of POST or PATCH must name the method', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const client = new HttpClient({ baseUrl: 'http://gw' });
    await expect(client.post('/a', {}, { retry: { times: 1 } })).rejects.toMatchObject({
      code: 'leyyo.http.client.unsafe-retry',
    });
    expect(fake.sent).toHaveLength(0);
    answers(fake, [status(503)]);
    await client.post('/a', {}, { retry: { times: 1, delayMs: 1, methods: ['POST'] } });
    expect(fake.sent).toHaveLength(2);
  });

  it('[1.6.4] Retry-After of the answer is waited instead of the delay; a longer one than maxDelayMs ends the tries', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    // A delay of a minute would outlast the test; Retry-After: 0 goes again at once.
    const client = new HttpClient({ baseUrl: 'http://gw', retry: { times: 1, delayMs: 60_000 } });
    answers(fake, [status(503, { 'retry-after': '0' })]);
    expect((await client.get('/a')).status).toBe(200);
    expect(fake.sent).toHaveLength(2);
    answers(fake, [status(503, { 'retry-after': new Date(Date.now() - 1000).toUTCString() })]);
    expect((await client.get('/a')).status).toBe(200);
    expect(fake.sent).toHaveLength(4);
    answers(fake, [status(503, { 'retry-after': '120' })]);
    await expect(client.get('/a')).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(fake.sent).toHaveLength(5);
  });

  it('[1.6.5] other errors, a body that is a stream and a canceled wait are not tried again', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const client = new HttpClient({ baseUrl: 'http://gw', retry: { times: 2, delayMs: 1 } });
    answers(fake, [status(400)]);
    await expect(client.get('/a')).rejects.toBeInstanceOf(BadRequestError);
    expect(fake.sent).toHaveLength(1);
    async function* chunks(): AsyncGenerator<Uint8Array> {
      yield await Promise.resolve(new Uint8Array([1]));
    }
    answers(fake, [status(503)]);
    await expect(client.put('/a', chunks())).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(fake.sent).toHaveLength(2);
    const slow = new HttpClient({
      baseUrl: 'http://gw',
      retry: { times: 2, delayMs: 60_000, jitter: 'none' },
    });
    const controller = new AbortController();
    answers(fake, [status(503)]);
    const pending = slow.get('/a', { signal: controller.signal });
    setTimeout(() => {
      controller.abort();
    }, 5);
    await expect(pending).rejects.toBeInstanceOf(HttpClientCanceledError);
    expect(fake.sent).toHaveLength(3);
  });

  it('[1.6.6] stream tries again until the headers came', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const client = new HttpClient({ baseUrl: 'http://gw', retry: { times: 1, delayMs: 1 } });
    answers(fake, [status(503)]);
    expect((await client.stream('GET', '/a')).status).toBe(200);
    expect(fake.sent).toHaveLength(2);
  });

  it('[1.6.7] times are 1 to 10, delays positive integers, methods not empty', () => {
    const of = (retry: object): string | undefined =>
      testTool.codeOf(
        () => new HttpClient({ baseUrl: 'http://gw', retry: retry as { times: number } }),
      );
    expect(of({ times: 0 })).toBe('leyyo.http.client.invalid-retry');
    expect(of({ times: 11 })).toBe('leyyo.http.client.invalid-retry');
    expect(of({ times: 1, methods: [] })).toBe('leyyo.http.client.invalid-retry');
    expect(of({ times: 1, delayMs: 0 })).toBe('leyyo.http.client.invalid-options');
    expect(of({ times: 1, maxDelayMs: 1.5 })).toBe('leyyo.http.client.invalid-options');
  });

  it('[1.6.8] the waits are fully jittered by default; jitter is checked with the client', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      // A delay of a minute would outlast the test; the full jitter with random 0 waits nothing.
      const client = new HttpClient({ baseUrl: 'http://gw', retry: { times: 1, delayMs: 60_000 } });
      answers(fake, [status(503)]);
      expect((await client.get('/a')).status).toBe(200);
      expect(fake.sent).toHaveLength(2);
      expect(random).toHaveBeenCalled();
    } finally {
      random.mockRestore();
    }
    const of = (retry: object): string | undefined =>
      testTool.codeOf(
        () => new HttpClient({ baseUrl: 'http://gw', retry: retry as { times: number } }),
      );
    expect(of({ times: 1, jitter: 'none' })).toBeUndefined();
    expect(of({ times: 1, jitter: 0.2 })).toBeUndefined();
    expect(of({ times: 1, jitter: 1.5 })).toBe('leyyo.util.retry.invalid-options');
    expect(of({ times: 1, jitter: 'half' })).toBe('leyyo.util.retry.invalid-options');
  });
});

describe('[1.7] response size', () => {
  it('[1.7.1] maxResponseBytes of the request, the client or the provider limits the body; 10 MiB by default', async () => {
    const fake = FakeHttpClientProvider.create()
      .client({ timeoutMs: 1000, maxResponseBytes: 8 })
      .attach();
    fake.answer = () => ({ status: 200, headers: {}, body: new Uint8Array(16) });
    const failed = await testTool.rejectionOf(() =>
      new HttpClient({ baseUrl: 'http://a' }).get('/x'),
    );
    expect(failed).toBeInstanceOf(HttpClientResponseTooLargeError);
    expect((failed as HttpClientResponseTooLargeError).params).toMatchObject({
      method: 'GET',
      url: 'http://a/x',
      limitBytes: 8,
    });
    const client = new HttpClient({ baseUrl: 'http://a', maxResponseBytes: 16 });
    expect((await client.get('/x')).status).toBe(200);
    await expect(client.get('/x', { maxResponseBytes: 15 })).rejects.toBeInstanceOf(
      HttpClientResponseTooLargeError,
    );
    expect(fake.sent.map((r) => r.maxResponseBytes)).toEqual([8, 16, 15]);
    provider.$testClear('http-client');
    const plain = FakeHttpClientProvider.create().client({ timeoutMs: 1000 }).attach();
    await new HttpClient({ baseUrl: 'http://a' }).get('/x');
    expect(plain.sent[0]?.maxResponseBytes).toBe(DEFAULT_MAX_RESPONSE_BYTES);
    expect(DEFAULT_MAX_RESPONSE_BYTES).toBe(10 * 1024 * 1024);
  });

  it('[1.7.2] maxResponseBytes is a positive integer', () => {
    for (const maxResponseBytes of [0, -1, 1.5]) {
      expect(testTool.codeOf(() => new HttpClient({ baseUrl: 'http://a', maxResponseBytes }))).toBe(
        'leyyo.http.client.invalid-options',
      );
    }
  });
});
