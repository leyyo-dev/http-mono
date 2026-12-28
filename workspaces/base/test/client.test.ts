import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { Readable } from 'node:stream';
import {
  asl,
  callSignal,
  BadGatewayError,
  BadRequestError,
  CallDeadlineError,
  callDeadline,
  ConflictError,
  config,
  correlation,
  defineAslRules,
  DeveloperError,
  ForbiddenError,
  InternalServerError,
  Logger,
  logger,
  NotFoundError,
  provider,
  ServiceUnavailableError,
  systemInfo,
  transportPolicy,
  UnauthorizedError,
} from '@leyyo/core';
import { viaHeader } from '@leyyo/common-http';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  DEFAULT_MAX_RESPONSE_BYTES,
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  DURATION_HEADER_KEY,
  DURATION_KIND_HEADER_KEY,
  HttpClient,
  HttpClientCanceledError,
  HttpClientHost,
  HttpClientNetworkError,
  HttpClientRequestInvalidError,
  HttpClientResponseTooLargeError,
  HttpClientTimeoutError,
  HttpClientUpstreamError,
  type HttpClientReply,
  type HttpClientRequest,
  type SignableRequest,
} from '@leyyo/http';
import { MemoryHttpClientProvider } from '@leyyo/http/testing';
import { FakeHttpClientProvider } from '@leyyo/http/testing';
import { CircuitOpenError, circuits } from '@leyyo/util-circuit';

afterEach(() => {
  provider.$testClear('http-client');
  correlation.$testReset();
  config.$testReset();
});

describe('client options', () => {
  test('[http-t72] baseUrl is an http(s) address without a query', () => {
    assert.equal(
      testTool.codeOf(() => new HttpClient({ baseUrl: 'gateway/orders' })),
      'leyyo.http.client.invalid-base-url',
    );
    assert.equal(
      testTool.codeOf(() => new HttpClient({ baseUrl: 'https://gw/orders?a=1' })),
      'leyyo.http.client.invalid-base-url',
    );
    assert.equal(new HttpClient({ baseUrl: 'https://gw/orders/' }).baseUrl, 'https://gw/orders');
  });

  test('[http-t73] a timeout is a positive integer, duration limits are positive and ascending', () => {
    assert.equal(
      testTool.codeOf(() => new HttpClient({ baseUrl: 'https://gw', timeoutMs: 0 })),
      'leyyo.http.client.invalid-options',
    );
    assert.equal(
      testTool.codeOf(() =>
        FakeHttpClientProvider.create()
          .client({ durationLimits: { warnMs: 0 } })
          .attach(),
      ),
      'leyyo.core.duration.invalid-limits',
    );
  });

  test('[http-t74] Authorization and Correlation-Id are never set by hand', () => {
    assert.equal(
      testTool.codeOf(
        () => new HttpClient({ baseUrl: 'https://gw', headers: { authorization: 'x' } }),
      ),
      'leyyo.http.client.reserved-header',
    );
  });

  test('[http-t75] a baseUrl with credentials is refused, without showing them', () => {
    for (const baseUrl of [
      'https://user:s3cret@gw/orders',
      'https://s3cret@gw',
      'https://u:s3cret@gw?a',
    ]) {
      const error = testTool.errorOf(() => new HttpClient({ baseUrl }));
      assert.ok(error instanceof DeveloperError);
      assert.equal(error.code, 'leyyo.http.client.credentials-in-base-url');
      assert.ok(!JSON.stringify({ ...error.params, m: String(error) }).includes('s3cret'));
    }
  });
});

describe('requests', () => {
  test('[http-t76] a request needs a provider and a timeout', async () => {
    const client = new HttpClient({ baseUrl: 'https://gw' });
    await assert.rejects(client.get('/a'), DeveloperError);
    FakeHttpClientProvider.create().attach();
    await assert.rejects(
      client.get('/a'),
      testMatch.error({
        code: 'leyyo.http.client.missing-timeout',
      }),
    );
  });

  test('[http-t77] the path is below baseUrl, never an address of its own', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const client = new HttpClient({ baseUrl: 'https://gw/orders' });
    await client.get('lines/1');
    assert.equal(fake.sent[0]?.url, 'https://gw/orders/lines/1');
    await client.get('');
    assert.equal(fake.sent[1]?.url, 'https://gw/orders');
    await assert.rejects(
      client.get('https://other/x'),
      testMatch.error({
        code: 'leyyo.http.client.absolute-path',
      }),
    );
    await assert.rejects(
      client.get('/a', { headers: { 'Correlation-Id': 'x' } }),
      testMatch.error({
        code: 'leyyo.http.client.reserved-header',
      }),
    );
  });

  test('[http-t78] the timeout of the request wins over the client and the provider', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    await new HttpClient({ baseUrl: 'https://gw' }).get('/a');
    await new HttpClient({ baseUrl: 'https://gw', timeoutMs: 50 }).get('/a');
    await new HttpClient({ baseUrl: 'https://gw', timeoutMs: 50 }).get('/a', { timeoutMs: 20 });
    testMatch.same(
      fake.sent.map((r) => r.timeoutMs),
      [100, 50, 20],
    );
  });

  test('[http-t79] anything else a provider throws is a network error', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    fake.answer = () => Promise.reject(new TypeError('socket hang up'));
    const error: unknown = await testTool.rejectionOf(
      new HttpClient({ baseUrl: 'https://gw' }).post('/a', { x: 1 }),
    );
    assert.ok(error instanceof HttpClientNetworkError);
    testMatch.like(error.params, {
      method: 'POST',
      $internal: { url: 'https://gw/a', durationKind: 'expected' },
    });
  });

  test('[http-t80] an unknown error status is a plain HttpError with that status', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    fake.answer = () => Promise.resolve({ status: 418, headers: {}, body: new Uint8Array() });
    await assert.rejects(
      new HttpClient({ baseUrl: 'https://gw' }).get('/tea'),
      testMatch.error({
        name: 'HttpError',
        params: { status: 418 },
      }),
    );
  });

  test('[http-t81] the url of an error never carries the query, whatever the provider put', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const client = new HttpClient({ baseUrl: 'https://gw' });
    const query = { token: 's3cret' };
    fake.answer = () => Promise.resolve({ status: 404, headers: {}, body: new Uint8Array() });
    const missing: unknown = await testTool.rejectionOf(client.get('/a', { query }));
    testMatch.like((missing as HttpClientNetworkError).params, {
      $internal: { url: 'https://gw/a' },
    });
    fake.answer = (r) => Promise.reject(new HttpClientNetworkError({ method: 'GET', url: r.url }));
    const failed: unknown = await testTool.rejectionOf(client.get('/a', { query }));
    assert.equal(fake.sent[1]?.url, 'https://gw/a?token=s3cret');
    testMatch.like((failed as HttpClientNetworkError).params, {
      $internal: { url: 'https://gw/a' },
    });
  });

  test('[http-t82] a bigint of a JSON body goes as its decimal text, a date as ISO 8601', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    // Velo: a branch's ledger entry, past 2^53.
    await new HttpClient({ baseUrl: 'https://gw' }).post('/ledger', {
      branch: 'velo-lisbon',
      number: 9007199254740993n,
      at: new Date('2026-11-19T08:30:00.000Z'),
    });
    const body = fake.sent[0]?.body;
    assert.ok(body instanceof Uint8Array);
    assert.equal(
      new TextDecoder().decode(body),
      '{"branch":"velo-lisbon","number":"9007199254740993","at":"2026-11-19T08:30:00.000Z"}',
    );
  });
});

describe('correlation header', () => {
  test('[http-t83] goes under the name of CORRELATION_HEADER, which is then reserved', async () => {
    config.load({ sources: [testTool.source({ CORRELATION_HEADER: 'X-Request-Id' })] });
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const client = new HttpClient({ baseUrl: 'https://gw', audience: 'internal' });
    await asl.$test({ correlationId: 'run-1' }, async () => {
      await client.get('/a');
      await client.get('/b', { headers: { 'Correlation-Id': 'own' } });
    });
    assert.equal(fake.sent[0]?.headers['X-Request-Id'], 'run-1');
    assert.equal(fake.sent[0].headers['Correlation-Id'], undefined);
    assert.equal(fake.sent[1]?.headers['Correlation-Id'], 'own');
    assert.equal(
      testTool.codeOf(
        () => new HttpClient({ baseUrl: 'https://gw', headers: { 'x-request-id': 'x' } }),
      ),
      'leyyo.http.client.reserved-header',
    );
  });

  test('[http-t84] CORRELATION=off sends none and frees the old name', async () => {
    config.load({ sources: [testTool.source({ CORRELATION: 'off' })] });
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const client = new HttpClient({ baseUrl: 'https://gw', headers: { 'Correlation-Id': 'own' } });
    await asl.$test({ correlationId: 'run-2' }, async () => {
      await client.get('/a');
    });
    assert.equal(fake.sent[0]?.headers['Correlation-Id'], 'own');
    assert.ok(!Object.values(fake.sent[0].headers).includes('run-2'));
  });

  test('[http-t85] the name given in code wins over the environment', async () => {
    config.load({ sources: [testTool.source({ CORRELATION_HEADER: 'X-Request-Id' })] });
    correlation.configure({ header: 'Trace-Id' });
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    await asl.$test({ correlationId: 'run-3' }, async () => {
      await new HttpClient({ baseUrl: 'https://gw', audience: 'internal' }).get('/a');
    });
    assert.equal(fake.sent[0]?.headers['Trace-Id'], 'run-3');
    assert.equal(fake.sent[0].headers['X-Request-Id'], undefined);
  });
});

/** A propagated field, as a service declares one. */
const tenant = defineAslRules<{ tenantId: string }>('test.http.Tenant', {
  tenantId: { type: 'leyyo.core.PlainText', propagate: true, maxLength: 64 },
});

describe('propagation', () => {
  test("[http-t86] the propagated fields go in the baggage header, after the request's own entries", async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const client = new HttpClient({ baseUrl: 'https://gw', audience: 'internal' });
    await asl.$test({}, async () => {
      tenant.set('tenantId', 't-5');
      await client.get('/a');
      await client.get('/b', { headers: { baggage: 'other=1' } });
    });
    assert.equal(fake.sent[0]?.headers['baggage'], 'test.http.Tenant.tenantId=%22t-5%22');
    assert.equal(fake.sent[1]?.headers['baggage'], 'other=1,test.http.Tenant.tenantId=%22t-5%22');
  });

  test('[http-t87] a client without the correlation id sends no baggage either, unless asked', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    await asl.$test({}, async () => {
      tenant.set('tenantId', 't-6');
      await new HttpClient({ baseUrl: 'https://x', shouldSendCorrelationId: false }).get('/a');
      await new HttpClient({
        baseUrl: 'https://x',
        shouldSendCorrelationId: false,
        shouldPropagate: true,
      }).get('/b');
    });
    assert.equal(fake.sent[0]?.headers['baggage'], undefined);
    assert.equal(fake.sent[1]?.headers['baggage'], 'test.http.Tenant.tenantId=%22t-6%22');
  });
});

describe('basic authentication', () => {
  test('[http-t88] basicAuth sends Authorization: Basic of user:password in UTF-8', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    await new HttpClient({
      baseUrl: 'https://druid',
      basicAuth: { user: 'admin', password: 'pässword' },
    }).get('/a');
    assert.equal(
      fake.sent[0]?.headers['Authorization'],
      `Basic ${Buffer.from('admin:pässword', 'utf8').toString('base64')}`,
    );
  });

  test('[http-t89] a function is read for every request; undefined sends none', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    let calls = 0;
    const client = new HttpClient({
      baseUrl: 'https://pinot',
      basicAuth: () => {
        calls++;
        return Promise.resolve(calls === 1 ? { user: 'u', password: 'p' } : undefined);
      },
    });
    await client.get('/a');
    await client.get('/b');
    assert.equal(calls, 2);
    assert.equal(fake.sent[0]?.headers['Authorization'], 'Basic dTpw');
    assert.equal(fake.sent[1]?.headers['Authorization'], undefined);
  });

  test('[http-t90] shouldSendToken: false leaves the credentials out', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const credentials = { user: 'u', password: 'p' };
    await new HttpClient({ baseUrl: 'https://x', basicAuth: credentials }).get('/a', {
      shouldSendToken: false,
    });
    await new HttpClient({
      baseUrl: 'https://x',
      basicAuth: credentials,
      shouldSendToken: false,
    }).get('/b');
    assert.equal(fake.sent[0]?.headers['Authorization'], undefined);
    assert.equal(fake.sent[1]?.headers['Authorization'], undefined);
  });

  test('[http-t91] tokenProvider with basicAuth, or a user with a colon, is a developer error', async () => {
    assert.equal(
      testTool.codeOf(
        () =>
          new HttpClient({
            baseUrl: 'https://x',
            tokenProvider: () => 't',
            basicAuth: { user: 'u', password: 'p' },
          }),
      ),
      'leyyo.http.client.conflicting-auth',
    );
    assert.equal(
      testTool.codeOf(
        () => new HttpClient({ baseUrl: 'https://x', basicAuth: { user: 'a:b', password: 'p' } }),
      ),
      'leyyo.http.client.invalid-basic-auth',
    );
    FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    await assert.rejects(
      new HttpClient({
        baseUrl: 'https://x',
        basicAuth: () => ({ user: 'a:b', password: 'p' }),
      }).get('/a'),
      testMatch.error({ code: 'leyyo.http.client.invalid-basic-auth' }),
    );
  });

  test('[http-t92] Authorization stays reserved with basicAuth', () => {
    assert.equal(
      testTool.codeOf(
        () =>
          new HttpClient({
            baseUrl: 'https://x',
            basicAuth: { user: 'u', password: 'p' },
            headers: { Authorization: 'Basic x' },
          }),
      ),
      'leyyo.http.client.reserved-header',
    );
  });
});

describe('retries', () => {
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

  test('[http-t93] retry of the client tries GET, PUT, DELETE again on 502, 503, 504 and failures; POST goes once', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const client = new HttpClient({ baseUrl: 'https://gw', retry: { times: 3, delayMs: 1 } });
    answers(fake, [status(502), new TypeError('socket hang up'), status(504)]);
    assert.equal((await client.get('/a')).status, 200);
    assert.equal(fake.sent.length, 4);
    answers(fake, [status(503)]);
    await client.put('/a', { x: 1 });
    assert.equal(fake.sent.length, 6);
    answers(fake, [status(503)]);
    await assert.rejects(client.post('/a', { x: 1 }), ServiceUnavailableError);
    assert.equal(fake.sent.length, 7);
    answers(fake, [status(503), status(503), status(503), status(503)]);
    await assert.rejects(client.delete('/a'), ServiceUnavailableError);
    assert.equal(fake.sent.length, 11);
  });

  test('[http-t320] a 500 is InternalServerError and never tried again', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const client = new HttpClient({ baseUrl: 'https://gw', retry: { times: 3, delayMs: 1 } });
    answers(fake, [status(500), status(500), status(500)]);
    await assert.rejects(client.get('/a'), InternalServerError);
    assert.equal(fake.sent.length, 1);
  });

  test('[http-t316] Retry-After is waited as it is, never jittered', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    // A full jitter at its lowest would not wait at all.
    vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      const client = new HttpClient({
        baseUrl: 'https://gw',
        retry: { times: 1, delayMs: 5_000, jitter: 'full' },
      });
      answers(fake, [status(503, { 'retry-after': '1' })]);
      const started = performance.now();
      assert.equal((await client.get('/a')).status, 200);
      assert.ok(performance.now() - started >= 950);
      assert.equal(fake.sent.length, 2);
    } finally {
      vi.restoreAllMocks();
    }
  });

  test('[http-t317] a body over maxResponseBytes is never tried again', async () => {
    const fake = FakeHttpClientProvider.create()
      .client({ timeoutMs: 1000, maxResponseBytes: 8 })
      .attach();
    fake.answer = () => ({ status: 200, headers: {}, body: new Uint8Array(16) });
    const client = new HttpClient({ baseUrl: 'https://gw', retry: { times: 3, delayMs: 1 } });
    const failed = await testTool.rejectionOf(() => client.get('/a'));
    assert.ok(failed instanceof HttpClientResponseTooLargeError);
    assert.equal(fake.sent.length, 1);
  });

  test('[http-t94] retry of the request wins over the client; false sends once', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const client = new HttpClient({ baseUrl: 'https://gw' });
    answers(fake, [status(503)]);
    await client.get('/a', { retry: { times: 1, delayMs: 1 } });
    assert.equal(fake.sent.length, 2);
    const retried = new HttpClient({ baseUrl: 'https://gw', retry: { times: 2, delayMs: 1 } });
    answers(fake, [status(503)]);
    await assert.rejects(retried.get('/a', { retry: false }), ServiceUnavailableError);
    assert.equal(fake.sent.length, 3);
  });

  test('[http-t95] a retry of POST or PATCH must name the method', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const client = new HttpClient({ baseUrl: 'https://gw' });
    await assert.rejects(
      client.post('/a', {}, { retry: { times: 1 } }),
      testMatch.error({
        code: 'leyyo.http.client.unsafe-retry',
      }),
    );
    assert.equal(fake.sent.length, 0);
    answers(fake, [status(503)]);
    await client.post('/a', {}, { retry: { times: 1, delayMs: 1, methods: ['POST'] } });
    assert.equal(fake.sent.length, 2);
  });

  test('[http-t96] Retry-After of the answer is waited instead of the delay; a longer one than maxDelayMs ends the tries', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    // A delay of a minute would outlast the test; Retry-After: 0 goes again at once.
    const client = new HttpClient({ baseUrl: 'https://gw', retry: { times: 1, delayMs: 60_000 } });
    answers(fake, [status(503, { 'retry-after': '0' })]);
    assert.equal((await client.get('/a')).status, 200);
    assert.equal(fake.sent.length, 2);
    answers(fake, [status(503, { 'retry-after': new Date(Date.now() - 1000).toUTCString() })]);
    assert.equal((await client.get('/a')).status, 200);
    assert.equal(fake.sent.length, 4);
    answers(fake, [status(503, { 'retry-after': '120' })]);
    await assert.rejects(client.get('/a'), ServiceUnavailableError);
    assert.equal(fake.sent.length, 5);
  });

  test('[http-t97] other errors, a body that is a stream and a canceled wait are not tried again', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const client = new HttpClient({ baseUrl: 'https://gw', retry: { times: 2, delayMs: 1 } });
    answers(fake, [status(400)]);
    await assert.rejects(client.get('/a'), BadRequestError);
    assert.equal(fake.sent.length, 1);
    async function* chunks(): AsyncGenerator<Uint8Array> {
      yield await Promise.resolve(new Uint8Array([1]));
    }
    answers(fake, [status(503)]);
    await assert.rejects(client.put('/a', chunks()), ServiceUnavailableError);
    assert.equal(fake.sent.length, 2);
    const slow = new HttpClient({
      baseUrl: 'https://gw',
      retry: { times: 2, delayMs: 60_000, jitter: 'none' },
    });
    const controller = new AbortController();
    answers(fake, [status(503)]);
    const pending = slow.get('/a', { signal: controller.signal });
    setTimeout(() => {
      controller.abort();
    }, 5);
    await assert.rejects(pending, HttpClientCanceledError);
    assert.equal(fake.sent.length, 3);
  });

  test('[http-t98] stream tries again until the headers came', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const client = new HttpClient({ baseUrl: 'https://gw', retry: { times: 1, delayMs: 1 } });
    answers(fake, [status(503)]);
    assert.equal((await client.stream('GET', '/a')).status, 200);
    assert.equal(fake.sent.length, 2);
  });

  test('[http-t99] times are 1 to 10, delays positive integers, methods not empty', () => {
    const of = (retry: object): string | undefined =>
      testTool.codeOf(
        () => new HttpClient({ baseUrl: 'https://gw', retry: retry as { times: number } }),
      );
    assert.equal(of({ times: 0 }), 'leyyo.http.client.invalid-retry');
    assert.equal(of({ times: 11 }), 'leyyo.http.client.invalid-retry');
    assert.equal(of({ times: 1, methods: [] }), 'leyyo.http.client.invalid-retry');
    assert.equal(of({ times: 1, delayMs: 0 }), 'leyyo.http.client.invalid-options');
    assert.equal(of({ times: 1, maxDelayMs: 1.5 }), 'leyyo.http.client.invalid-options');
  });

  test('[http-t100] the waits are fully jittered by default; jitter is checked with the client', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      // A delay of a minute would outlast the test; the full jitter with random 0 waits nothing.
      const client = new HttpClient({
        baseUrl: 'https://gw',
        retry: { times: 1, delayMs: 60_000 },
      });
      answers(fake, [status(503)]);
      assert.equal((await client.get('/a')).status, 200);
      assert.equal(fake.sent.length, 2);
      assert.ok(random.mock.calls.length > 0);
    } finally {
      random.mockRestore();
    }
    const of = (retry: object): string | undefined =>
      testTool.codeOf(
        () => new HttpClient({ baseUrl: 'https://gw', retry: retry as { times: number } }),
      );
    assert.equal(of({ times: 1, jitter: 'none' }), undefined);
    assert.equal(of({ times: 1, jitter: 0.2 }), undefined);
    assert.equal(of({ times: 1, jitter: 1.5 }), 'leyyo.util.retry.invalid-options');
    assert.equal(of({ times: 1, jitter: 'half' }), 'leyyo.util.retry.invalid-options');
  });

  test('[http-t101] a circuit fails requests at once after too many server failures; a 4xx never counts', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const client = new HttpClient({
      baseUrl: 'https://gw',
      name: 'stock',
      retry: { times: 3, delayMs: 1 },
      circuit: { windowSize: 2, minimumCalls: 2, openMs: 60_000 },
    });
    answers(fake, [status(404), status(404), status(404)]);
    for (let i = 0; i < 3; i++) {
      await assert.rejects(client.get('/a'), NotFoundError);
    }
    answers(fake, [status(503), status(503), status(503), status(503)]);
    // Two tries fail and open the circuit; the next try meets it and is not tried again: the
    // request answers the failure it waited for, not the circuit (nvl-t908).
    const failed = await testTool.rejectionOf(() => client.get('/a'));
    assert.ok(failed instanceof ServiceUnavailableError);
    assert.ok(!(failed instanceof CircuitOpenError));
    assert.equal(fake.sent.length, 5);
    const sent = fake.sent.length;
    await assert.rejects(client.get('/a'), CircuitOpenError);
    assert.equal(fake.sent.length, sent);
    circuits.$testReset();
  });

  test('[http-t332] a request whose retry meets the circuit its own tries opened answers its time limit, a 504', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 20 }).attach();
    fake.answer = () => new Promise<HttpClientReply>(() => undefined);
    const client = new HttpClient({
      baseUrl: 'https://gw',
      name: 'warehouse',
      retry: { times: 2, delayMs: 1 },
      circuit: { windowSize: 2, minimumCalls: 2, openMs: 60_000 },
    });
    // Two tries run out of time and open the circuit; the third meets it.
    const failed = await testTool.rejectionOf(() => client.get('/stock'));
    assert.ok(failed instanceof HttpClientTimeoutError);
    assert.equal(failed.params['$status'], 504);
    assert.equal(fake.sent.length, 2);
    // A request that has not waited is refused by the circuit at once.
    await assert.rejects(client.get('/stock'), CircuitOpenError);
    assert.equal(fake.sent.length, 2);
    circuits.$testReset();
  });
});

describe('response size', () => {
  test('[http-t102] maxResponseBytes of the request, the client or the provider limits the body; 10 MiB by default', async () => {
    const fake = FakeHttpClientProvider.create()
      .client({ timeoutMs: 1000, maxResponseBytes: 8 })
      .attach();
    fake.answer = () => ({ status: 200, headers: {}, body: new Uint8Array(16) });
    const failed = await testTool.rejectionOf(() =>
      new HttpClient({ baseUrl: 'https://a' }).get('/x'),
    );
    assert.ok(failed instanceof HttpClientResponseTooLargeError);
    testMatch.like(failed.params, {
      method: 'GET',
      limitBytes: 8,
      $internal: { url: 'https://a/x' },
    });
    const client = new HttpClient({ baseUrl: 'https://a', maxResponseBytes: 16 });
    assert.equal((await client.get('/x')).status, 200);
    await assert.rejects(
      client.get('/x', { maxResponseBytes: 15 }),
      HttpClientResponseTooLargeError,
    );
    testMatch.same(
      fake.sent.map((r) => r.maxResponseBytes),
      [8, 16, 15],
    );
    provider.$testClear('http-client');
    const plain = FakeHttpClientProvider.create().client({ timeoutMs: 1000 }).attach();
    await new HttpClient({ baseUrl: 'https://a' }).get('/x');
    assert.equal(plain.sent[0]?.maxResponseBytes, DEFAULT_MAX_RESPONSE_BYTES);
    assert.equal(DEFAULT_MAX_RESPONSE_BYTES, 10 * 1024 * 1024);
  });

  test('[http-t103] maxResponseBytes is a positive integer', () => {
    for (const maxResponseBytes of [0, -1, 1.5]) {
      assert.equal(
        testTool.codeOf(() => new HttpClient({ baseUrl: 'https://a', maxResponseBytes })),
        'leyyo.http.client.invalid-options',
      );
    }
  });
});

describe('time limits', () => {
  test('[http-t104] timeoutMs ends a try whose provider never answers; each try of a retry has its own', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 50 }).attach();
    // The first try hangs and ignores its signal; the second answers.
    fake.answer = () =>
      fake.sent.length === 1
        ? new Promise<HttpClientReply>(() => undefined)
        : FakeHttpClientProvider.reply(200);
    const retried = new HttpClient({ baseUrl: 'https://gw', retry: { times: 1, delayMs: 1 } });
    assert.equal((await retried.get('/a')).status, 200);
    assert.equal(fake.sent.length, 2);
    assert.equal(fake.sent[0]?.signal?.aborted, true);
    assert.equal(fake.sent[1]?.signal?.aborted, false);
    fake.answer = () => new Promise<HttpClientReply>(() => undefined);
    const started = performance.now();
    const failed = await testTool.rejectionOf(() =>
      new HttpClient({ baseUrl: 'https://gw' }).get('/b', { timeoutMs: 30 }),
    );
    assert.ok(failed instanceof HttpClientTimeoutError);
    testMatch.like(failed.params, {
      method: 'GET',
      timeoutMs: 30,
      $internal: { url: 'https://gw/b' },
    });
    assert.ok(performance.now() - started < 1000);
  });

  test("[http-t105] the deadline a provider sees as a cancel is a timeout; the caller's cancel stays a cancel", async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 30 }).attach();
    // A provider that rejects as canceled once its signal aborts, as the libraries do.
    fake.answer = (request) =>
      new Promise<HttpClientReply>((_resolve, reject) => {
        request.signal?.addEventListener('abort', () => {
          reject(new HttpClientCanceledError({ method: request.method, url: request.url }));
        });
      });
    const client = new HttpClient({ baseUrl: 'https://gw' });
    await assert.rejects(client.get('/a'), HttpClientTimeoutError);
    const controller = new AbortController();
    const pending = client.get('/a', { signal: controller.signal, timeoutMs: 1000 });
    controller.abort();
    await assert.rejects(pending, HttpClientCanceledError);
  });

  test("[http-t325] a request given no signal stops with the call's signal; its own signal wins", async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 1000 }).attach();
    fake.answer = (request) =>
      new Promise<HttpClientReply>((_resolve, reject) => {
        request.signal?.addEventListener('abort', () => {
          reject(new HttpClientCanceledError({ method: request.method, url: request.url }));
        });
      });
    const client = new HttpClient({ baseUrl: 'https://gw' });
    const call = new AbortController();
    await asl.$test({ correlationId: 'call-1' }, async () => {
      callSignal.set(call.signal);
      const pending = client.get('/a');
      const own = new AbortController();
      const kept = client.get('/b', { signal: own.signal, timeoutMs: 30 });
      call.abort();
      await assert.rejects(pending, HttpClientCanceledError);
      // Its own signal is not aborted: it ends at its own time limit, not with the call.
      await assert.rejects(kept, HttpClientTimeoutError);
    });
    // The call's deadline passed: a time limit (504), not a cancel (vs-nestjs, nvl-t548).
    const late = new AbortController();
    await asl.$test({ correlationId: 'call-2' }, async () => {
      callSignal.set(late.signal);
      const pending = client.get('/c');
      late.abort(new CallDeadlineError({ timeoutMs: 300 }));
      await assert.rejects(pending, HttpClientTimeoutError);
    });
  });

  test('[http-t106] streamIdleTimeoutMs of the request, the client or the provider limits the wait for a chunk; 0 waits', async () => {
    /** A chunk, then the next one after 100 ms, or the end when the request was ended. */
    async function* slow(request: HttpClientRequest): AsyncGenerator<Uint8Array> {
      yield new Uint8Array([97]);
      await testTool.settle(100);
      if (request.signal?.aborted !== true) {
        yield new Uint8Array([98]);
      }
    }
    MemoryHttpClientProvider.create()
      .client({ timeoutMs: 1000, streamIdleTimeoutMs: 30 })
      .handle((request) => ({ status: 200, headers: {}, body: slow(request) }))
      .attach();
    const read = async (client: HttpClient, idle?: number): Promise<string> => {
      const answer = await client.stream('GET', '/a', {
        ...(idle === undefined ? {} : { streamIdleTimeoutMs: idle }),
      });
      let text = '';
      for await (const chunk of answer.body) {
        text += new TextDecoder().decode(chunk);
      }
      return text;
    };
    const failed = await testTool.rejectionOf(() =>
      read(new HttpClient({ baseUrl: 'https://gw' })),
    );
    assert.ok(failed instanceof HttpClientTimeoutError);
    testMatch.like(failed.params, {
      method: 'GET',
      timeoutMs: 30,
      $internal: { url: 'https://gw/a' },
    });
    const patient = new HttpClient({ baseUrl: 'https://gw', streamIdleTimeoutMs: 0 });
    assert.equal(await read(patient), 'ab');
    await assert.rejects(read(patient, 50), HttpClientTimeoutError);
    assert.equal(await read(new HttpClient({ baseUrl: 'https://gw' }), 500), 'ab');
    assert.equal(DEFAULT_STREAM_IDLE_TIMEOUT_MS, 60_000);
  });

  test('[http-t107] streamIdleTimeoutMs is an integer of milliseconds, 0 or more', async () => {
    for (const streamIdleTimeoutMs of [-1, 1.5]) {
      assert.equal(
        testTool.codeOf(() => new HttpClient({ baseUrl: 'https://a', streamIdleTimeoutMs })),
        'leyyo.http.client.invalid-options',
      );
      assert.equal(
        testTool.codeOf(() =>
          FakeHttpClientProvider.create().client({ timeoutMs: 1, streamIdleTimeoutMs }).attach(),
        ),
        'leyyo.http.client.invalid-options',
      );
    }
    assert.equal(
      testTool.codeOf(() => new HttpClient({ baseUrl: 'https://a', streamIdleTimeoutMs: 0 })),
      undefined,
    );
    FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const failed = await testTool.rejectionOf(() =>
      new HttpClient({ baseUrl: 'https://a' }).stream('GET', '/x', { streamIdleTimeoutMs: -5 }),
    );
    assert.ok(failed instanceof DeveloperError);
  });

  test('[http-t108] HTTP_CLIENT_* are the defaults after the provider; a value in code wins, an invalid one fails the load', async () => {
    config.load({
      sources: [
        testTool.source({
          HTTP_CLIENT_TIMEOUT_MS: '50',
          HTTP_CLIENT_MAX_RESPONSE_BYTES: '8',
          HTTP_CLIENT_STREAM_IDLE_TIMEOUT_MS: '0',
        }),
      ],
    });
    const fake = FakeHttpClientProvider.create().attach();
    fake.answer = () => ({ status: 200, headers: {}, body: new Uint8Array(4) });
    await new HttpClient({ baseUrl: 'https://a' }).get('/x');
    await new HttpClient({ baseUrl: 'https://a', timeoutMs: 70 }).get('/x', {
      maxResponseBytes: 16,
    });
    testMatch.same(
      fake.sent.map((r) => [r.timeoutMs, r.maxResponseBytes]),
      [
        [50, 8],
        [70, 16],
      ],
    );
    config.$testReset();
    assert.throws(() =>
      config.load({ sources: [testTool.source({ HTTP_CLIENT_MAX_RESPONSE_BYTES: '0' })] }),
    );
  });

  test('[http-t109] timeoutMs and streamIdleTimeoutMs above the longest timer (2^31 - 1 ms) are refused', () => {
    const tooLong = 2_147_483_648;
    for (const options of [{ timeoutMs: tooLong }, { streamIdleTimeoutMs: tooLong }]) {
      assert.equal(
        testTool.codeOf(() => new HttpClient({ baseUrl: 'https://a', ...options })),
        'leyyo.http.client.invalid-options',
      );
      assert.equal(
        testTool.codeOf(() =>
          FakeHttpClientProvider.create()
            .client({ timeoutMs: 1, ...options })
            .attach(),
        ),
        'leyyo.http.client.invalid-options',
      );
      provider.$testClear('http-client');
    }
    assert.equal(
      testTool.codeOf(() => new HttpClient({ baseUrl: 'https://a', timeoutMs: tooLong - 1 })),
      undefined,
    );
    assert.throws(() =>
      config.load({ sources: [testTool.source({ HTTP_CLIENT_TIMEOUT_MS: String(tooLong) })] }),
    );
  });

  test('[http-t110] a stream whose provider answers after timeoutMs is HttpClientTimeoutError; the late answer is closed', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 1000 }).attach();
    let seen: HttpClientRequest | undefined;
    let isClosed = false;
    vi.spyOn(fake, 'stream').mockImplementation(async (request) => {
      seen = request;
      await testTool.settle(100);
      return {
        status: 200,
        headers: {},
        body: {
          [Symbol.asyncIterator]: () => ({
            next: () => Promise.resolve({ done: true, value: undefined }),
            return: () => {
              isClosed = true;
              return Promise.resolve({ done: true, value: undefined });
            },
          }),
        },
      };
    });
    const started = performance.now();
    const failed = await testTool.rejectionOf(() =>
      new HttpClient({ baseUrl: 'https://a' }).stream('GET', '/x', { timeoutMs: 30 }),
    );
    assert.ok(failed instanceof HttpClientTimeoutError);
    testMatch.like(failed.params, {
      method: 'GET',
      timeoutMs: 30,
      $internal: { url: 'https://a/x' },
    });
    assert.ok(performance.now() - started < 90);
    assert.equal(seen?.signal?.aborted, true);
    await vi.waitFor(() => {
      assert.equal(isClosed, true);
    });
  });
});

describe('error answers', () => {
  test('[http-t111] keys that are names of every object (__proto__, constructor, prototype) in an error answer pollute nothing', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 1000 }).attach();
    const text =
      '{"name":"ServiceUnavailableError","message":"down","params":{"__proto__":{"isPolluted":true},"constructor":{"prototype":{"isPolluted":true}},"reason":"maintenance"}}';
    fake.answer = () => ({
      status: 503,
      headers: { 'content-type': 'application/json' },
      body: new TextEncoder().encode(text),
    });
    const failed = await testTool.rejectionOf(() =>
      new HttpClient({ baseUrl: 'https://a' }).get('/x'),
    );
    assert.ok(failed instanceof ServiceUnavailableError);
    assert.equal(({} as { isPolluted?: boolean }).isPolluted, undefined);
    assert.equal(Object.getPrototypeOf(failed.params), Object.prototype);
    assert.equal(Object.hasOwn(failed.params, '__proto__'), false);
    assert.equal(Object.hasOwn(failed.params, 'constructor'), false);
  });

  test('[http-t278] a known error is revived only with its own status, without the duration of the call on the wire; at another status it is the class of the status', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 1000 }).attach();
    const text = '{"name":"NotFoundError","message":"no such order","params":{"orderId":7}}';
    let code = 404;
    fake.answer = () => ({
      status: code,
      headers: { 'content-type': 'application/json' },
      body: new TextEncoder().encode(text),
    });
    const client = new HttpClient({ baseUrl: 'https://a', audience: 'internal' });
    const found = await testTool.rejectionOf(() => client.get('/x'));
    assert.ok(found instanceof NotFoundError);
    assert.equal(found.message, 'no such order');
    assert.equal(found.params['orderId'], 7);
    // The call's address and duration are logged here, never passed on to this service's caller.
    const internal = found.params['$internal'] as Record<string, unknown>;
    assert.equal(internal['url'], 'https://a/x');
    assert.equal(typeof internal['durationMs'], 'number');
    testMatch.same(found.toPublicJSON().params, { orderId: 7 });
    code = 409;
    const other = await testTool.rejectionOf(() => client.get('/x'));
    assert.ok(other instanceof ConflictError);
    assert.equal(other instanceof NotFoundError, false);
    assert.equal(other.params['status'], 409);
    testMatch.like(other.sensitive['body'], { name: 'NotFoundError', params: { orderId: 7 } });
  });

  test('[http-t279] durationLimits writes no log; the duration and its kind go to the headers and the error params', async () => {
    const lines = logger.$testCapture();
    try {
      const fake = FakeHttpClientProvider.create().client({ timeoutMs: 1000 }).attach();
      let code = 200;
      fake.answer = () =>
        new Promise<HttpClientReply>((resolve) => {
          setTimeout(() => {
            resolve({ status: code, headers: {}, body: new Uint8Array() });
          }, 20);
        });
      const client = new HttpClient({
        baseUrl: 'https://a',
        durationLimits: { warnMs: 1, errorMs: 2 },
      });
      const res = await client.get('/x');
      assert.equal(res.headers[DURATION_KIND_HEADER_KEY], 'error');
      assert.ok(Number(res.headers[DURATION_HEADER_KEY]) >= 2);
      code = 404;
      const failed = await testTool.rejectionOf(() => client.get('/x'));
      assert.ok(failed instanceof NotFoundError);
      testMatch.like(failed.params, { $internal: { durationKind: 'error' } });
      assert.equal(lines.length, 0);
    } finally {
      logger.$testReset();
    }
  });
});

describe('error statuses given back (http-10)', () => {
  const json = (code: number, value: unknown): HttpClientReply => ({
    status: code,
    headers: { 'content-type': 'application/json' },
    body: new TextEncoder().encode(JSON.stringify(value)),
  });

  test('[http-t338] shouldReturnErrorStatus gives back an error status with its body; without it the error is thrown', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 1000 }).attach();
    const answer = { code: 'DuplicatedKeyException', detail: 'key exists' };
    fake.answer = () => json(409, answer);
    const raw = new HttpClient({ baseUrl: 'https://db', shouldReturnErrorStatus: true });
    const reply = await raw.post('/command', { q: 'create' });
    assert.equal(reply.status, 409);
    testMatch.same(reply.body, answer);
    assert.equal(typeof reply.headers[DURATION_HEADER_KEY], 'string');
    // A request may turn it off, and a client without it throws.
    await assert.rejects(raw.get('/x', { shouldReturnErrorStatus: false }), ConflictError);
    const plain = new HttpClient({ baseUrl: 'https://db' });
    await assert.rejects(plain.get('/x'), ConflictError);
    testMatch.like(await plain.get('/x', { shouldReturnErrorStatus: true }), { status: 409 });
    // A 401 is given back as it is too, never as HttpClientUpstreamError.
    fake.answer = () => ({
      status: 401,
      headers: { 'content-type': 'text/plain' },
      body: new TextEncoder().encode('no'),
    });
    testMatch.like(await raw.get('/x'), { status: 401, body: 'no' });
    // A body that cannot be decoded is given as its bytes.
    fake.answer = () => ({
      status: 500,
      headers: { 'content-type': 'application/json' },
      body: new TextEncoder().encode('{nope'),
    });
    const broken = await raw.get('/x');
    assert.ok(broken.body instanceof Uint8Array);
  });

  test('[http-t339] a 503 given back is tried again first; a failure without an answer still throws', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 1000 }).attach();
    let calls = 0;
    fake.answer = () => {
      calls++;
      return json(503, { tries: calls });
    };
    const raw = new HttpClient({
      baseUrl: 'https://db',
      shouldReturnErrorStatus: true,
      retry: { times: 2, delayMs: 1 },
    });
    const reply = await raw.get('/x');
    assert.equal(calls, 3);
    testMatch.same({ status: reply.status, body: reply.body }, { status: 503, body: { tries: 3 } });
    fake.answer = () => Promise.reject(new TypeError('socket hang up'));
    await assert.rejects(raw.get('/x', { retry: false }), HttpClientNetworkError);
  });

  test('[http-t340] stream gives back an error status with its body as one chunk', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 1000 }).attach();
    fake.answer = () => json(400, { error: 'bad query' });
    const raw = new HttpClient({ baseUrl: 'https://db', shouldReturnErrorStatus: true });
    const reply = await raw.stream('GET', '/x');
    assert.equal(reply.status, 400);
    const chunks: Uint8Array[] = [];
    for await (const chunk of reply.body) {
      chunks.push(chunk);
    }
    assert.equal(chunks.length, 1);
    testMatch.same(JSON.parse(new TextDecoder().decode(chunks[0])), { error: 'bad query' });
  });
});

describe('shutdown', () => {
  test('[http-t112] a provider that fails to close is a warning with its name; the shutdown hook still ends', async () => {
    const fake = FakeHttpClientProvider.create('outbound').client({ timeoutMs: 1000 }).attach();
    const broken = new TypeError('agent broke');
    vi.spyOn(fake, 'close').mockRejectedValue(broken);
    const warnings: unknown[][] = [];
    const proto = Logger.prototype as unknown as { readonly warn: unknown };
    vi.spyOn(proto, 'warn', 'get').mockReturnValue((...args: unknown[]) => {
      warnings.push(args);
    });
    try {
      await new HttpClientHost().close();
    } finally {
      vi.restoreAllMocks();
    }
    const said = warnings.filter((l) => l[0] === 'an http client provider failed to close');
    assert.equal(said.length, 1);
    assert.equal(said[0]?.[1], broken);
    testMatch.like(said[0][2], { provider: fake.label });
    // Without a provider there is nothing to close.
    provider.$testClear('http-client');
    await new HttpClientHost().close();
  });
});

describe('request signer', () => {
  test('[http-t113] signer sees the method, the URL with its query, the headers and the encoded body; its headers are sent', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const seen: SignableRequest[] = [];
    const client = new HttpClient({
      baseUrl: 'https://ses',
      headers: { 'X-Date': 'old' },
      shouldSendCorrelationId: false,
      signer: (request) => {
        seen.push(request);
        return { Authorization: 'TC3-HMAC-SHA256 Signature=abc', 'x-date': 'new' };
      },
    });
    await client.post('/send', { a: 1 }, { query: { b: '2' } });
    assert.ok(seen[0]);
    assert.equal(seen[0].method, 'POST');
    assert.equal(seen[0].url, 'https://ses/send?b=2');
    assert.equal(seen[0].headers['Content-Type'], 'application/json');
    assert.equal(seen[0].headers['Authorization'], undefined);
    assert.equal(seen[0].isStreamBody, false);
    assert.equal(new TextDecoder().decode(seen[0].body), '{"a":1}');
    const sent = fake.sent[0]?.headers ?? {};
    assert.equal(sent['Authorization'], 'TC3-HMAC-SHA256 Signature=abc');
    assert.equal(sent['x-date'], 'new');
    assert.equal(sent['X-Date'], undefined);
  });

  test('[http-t114] every try is signed again', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const replies = [503];
    fake.answer = () =>
      Promise.resolve({ status: replies.shift() ?? 200, headers: {}, body: new Uint8Array() });
    let calls = 0;
    const client = new HttpClient({
      baseUrl: 'https://x',
      retry: { times: 2, delayMs: 1 },
      signer: () => ({ Authorization: `Sig ${String(++calls)}` }),
    });
    await client.get('/a');
    assert.equal(calls, 2);
    assert.equal(fake.sent[0]?.headers['Authorization'], 'Sig 1');
    assert.equal(fake.sent[1]?.headers['Authorization'], 'Sig 2');
  });

  test('[http-t115] shouldSendToken: false leaves the signature out; a stream body is not given', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const seen: SignableRequest[] = [];
    const client = new HttpClient({
      baseUrl: 'https://x',
      signer: (request) => {
        seen.push(request);
        return { Authorization: 'Sig' };
      },
    });
    await client.get('/a', { shouldSendToken: false });
    assert.equal(seen.length, 0);
    assert.equal(fake.sent[0]?.headers['Authorization'], undefined);
    await client.post('/b', Readable.from([new Uint8Array([1])]));
    assert.ok(seen[0]);
    assert.equal(seen[0].isStreamBody, true);
    assert.equal(seen[0].body, undefined);
  });

  test('[http-t116] signer with tokenProvider, or a signer that gives the correlation header, is a developer error', async () => {
    assert.equal(
      testTool.codeOf(
        () =>
          new HttpClient({
            baseUrl: 'https://x',
            tokenProvider: () => 't',
            signer: () => ({}),
          }),
      ),
      'leyyo.http.client.conflicting-auth',
    );
    FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    await assert.rejects(
      new HttpClient({
        baseUrl: 'https://x',
        signer: () => ({ 'Correlation-Id': 'x' }),
      }).get('/a'),
      testMatch.error({ code: 'leyyo.http.client.reserved-header' }),
    );
  });
});

describe('deadline and Via', () => {
  test('[http-t282] sends the time left of the call and its hops, and waits no longer than the deadline', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 5000 }).attach();
    const client = new HttpClient({ baseUrl: 'https://gw', audience: 'internal' });
    const own = `1.1 ${systemInfo.serviceName ?? 'leyyo'}`;
    await client.get('/plain');
    assert.equal(fake.sent[0]?.headers['Request-Timeout'], '5');
    assert.equal(fake.sent[0].headers['Via'], own);
    await asl.$test({}, async () => {
      viaHeader.fromInbound({ via: '1.1 gateway' });
      callDeadline.set(400);
      await client.get('/inside');
    });
    const inside = fake.sent[1];
    const left = Number(inside?.headers['Request-Timeout']);
    assert.ok(left > 0.3 && left <= 0.4, String(left));
    assert.ok((inside?.timeoutMs ?? 0) <= 400);
    assert.equal(inside?.headers['Via'], `1.1 gateway, ${own}`);
    const quiet = new HttpClient({
      baseUrl: 'https://gw',
      audience: 'internal',
      shouldPropagate: false,
    });
    await quiet.get('/third-party');
    assert.equal(fake.sent[2]?.headers['Request-Timeout'], undefined);
    assert.equal(fake.sent[2]?.headers['Via'], undefined);
  });

  test('[http-t283] a call whose deadline passed sends nothing and fails with CallDeadlineError', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 5000 }).attach();
    const client = new HttpClient({ baseUrl: 'https://gw' });
    await asl.$test({}, async () => {
      callDeadline.set(0);
      await assert.rejects(client.get('/late'), CallDeadlineError);
    });
    assert.equal(fake.sent.length, 0);
  });
});

/** A JSON answer of `status` with `body`. */
const jsonReply = (status: number, body: unknown): HttpClientReply =>
  FakeHttpClientProvider.reply(status, body);

describe('headers that cannot be sent', () => {
  test('[http-t289] a header value with CR, LF or past Latin-1, or a name that is not a token, is a bad request; nothing is sent', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const client = new HttpClient({ baseUrl: 'https://gw' });
    const bad = [
      { 'X-Name': 'a\r\nInjected: 1' },
      { 'X-Name': 'a\nb' },
      { 'X-Name': 'nul\u0000' },
      { 'X-Name': 'Zoë 😀' },
      { 'X Name': '1' },
      { 'X-Name:': '1' },
    ];
    for (const headers of bad) {
      const failed = await testTool.rejectionOf(() => client.get('/a', { headers }));
      assert.ok(failed instanceof BadRequestError, JSON.stringify(headers));
      assert.equal(failed.params['method'], 'GET');
      // A value from a caller stays out of the error.
      assert.ok(!JSON.stringify(failed.params).includes('Injected'));
    }
    const configured = new HttpClient({ baseUrl: 'https://gw', headers: { 'X-Name': 'a\r\nb' } });
    await assert.rejects(configured.get('/a'), BadRequestError);
    assert.equal(fake.sent.length, 0);
    // Latin-1 (obs-text) and tabs go as they are.
    await client.get('/a', { headers: { 'X-Name': 'Zoë\tx' } });
    assert.equal(fake.sent[0]?.headers['X-Name'], 'Zoë\tx');
  });

  test('[http-t290] bad header values never open the circuit and are never tried again', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const client = new HttpClient({
      baseUrl: 'https://gw',
      name: 'header-circuit',
      retry: { times: 3, delayMs: 1 },
      circuit: { windowSize: 3, minimumCalls: 3, failureRate: 0.5, openMs: 60_000 },
    });
    for (let i = 0; i < 3; i++) {
      await assert.rejects(
        client.get('/a', { headers: { 'X-User': 'a\r\nb: 1' } }),
        BadRequestError,
      );
    }
    assert.equal(fake.sent.length, 0);
    assert.equal((await client.get('/a')).status, 200);
    assert.equal(fake.sent.length, 1);
    circuits.$testReset();
  });

  test('[http-t315] a path that would leave baseUrl never opens the circuit and is never tried again', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const client = new HttpClient({
      baseUrl: 'https://gw/orders',
      name: 'path-circuit',
      retry: { times: 3, delayMs: 1 },
      circuit: { windowSize: 3, minimumCalls: 3, failureRate: 0.5, openMs: 60_000 },
    });
    for (const path of ['/../iam', '/%2e%2e/iam', '/a?x=1', '/a#b']) {
      await assert.rejects(client.get(path), BadRequestError);
    }
    assert.equal(fake.sent.length, 0);
    assert.equal((await client.get('/a')).status, 200);
    assert.equal(fake.sent.length, 1);
    circuits.$testReset();
  });

  test('[http-t291] a value the signer gives is checked with the rest, before anything is sent', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const client = new HttpClient({
      baseUrl: 'https://gw',
      signer: () => ({ 'X-Signature': 'a\r\nb' }),
    });
    await assert.rejects(client.get('/a'), BadRequestError);
    assert.equal(fake.sent.length, 0);
  });

  test("[http-t292] a library's refusal to build the request is HttpClientRequestInvalidError (500), never tried again and never counted by the circuit", async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const client = new HttpClient({
      baseUrl: 'https://gw',
      name: 'local-circuit',
      retry: { times: 3, delayMs: 1 },
      circuit: { windowSize: 2, minimumCalls: 2, openMs: 60_000 },
    });
    const refusals: Error[] = [
      Object.assign(new TypeError('Invalid character in header content'), {
        code: 'ERR_INVALID_CHAR',
      }),
      Object.assign(new Error('invalid header key'), { code: 'UND_ERR_INVALID_ARG' }),
      new TypeError('Headers.append: "a b" is an invalid header name.'),
      new Error('request error', {
        cause: Object.assign(new TypeError('bad'), { code: 'ERR_INVALID_HTTP_TOKEN' }),
      }),
    ];
    for (const refusal of refusals) {
      fake.answer = () => Promise.reject(refusal);
      const failed = await testTool.rejectionOf(() => client.get('/a'));
      assert.ok(failed instanceof HttpClientRequestInvalidError, refusal.message);
      assert.ok(failed instanceof InternalServerError);
    }
    assert.equal(fake.sent.length, refusals.length);
    fake.answer = () => FakeHttpClientProvider.reply(200);
    assert.equal((await client.get('/a')).status, 200);
    // A broken connection is still a network error.
    fake.answer = () =>
      Promise.reject(new TypeError('fetch failed', { cause: new Error('reset') }));
    await assert.rejects(client.get('/a', { retry: false }), HttpClientNetworkError);
    circuits.$testReset();
  });
});

describe('paths that would leave baseUrl', () => {
  test('[http-t293] a . or .. segment (also percent-encoded or after a backslash), a raw ? or # is a bad request; nothing is sent', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 100 }).attach();
    const client = new HttpClient({
      baseUrl: 'https://gw/order-service',
      tokenProvider: () => 'service-token',
      retry: { times: 2, delayMs: 1 },
    });
    const bad = [
      '/orders/../../iam-service/admin',
      '/orders/%2e%2e/%2E%2E/iam-service',
      '/orders/.%2e/x',
      '/orders/..%2f..%2fiam-service',
      '/orders/..\\..\\iam-service',
      '/orders/./x',
      '..',
      '/orders/42?role=admin',
      '/orders/42#x',
    ];
    for (const path of bad) {
      const failed = await testTool.rejectionOf(() => client.get(path));
      assert.ok(failed instanceof BadRequestError, path);
      assert.equal(failed.params['path'], undefined, path);
      assert.equal(failed.sensitive['path'], path);
    }
    assert.equal(fake.sent.length, 0);
    // An encoded value stays one segment below baseUrl.
    for (const orderId of ['a.b', '...', 'a/b', '42?role=admin']) {
      await client.get(`/orders/${encodeURIComponent(orderId)}`);
    }
    testMatch.same(
      fake.sent.map((r) => r.url),
      [
        'https://gw/order-service/orders/a.b',
        'https://gw/order-service/orders/...',
        'https://gw/order-service/orders/a%2Fb',
        'https://gw/order-service/orders/42%3Frole%3Dadmin',
      ],
    );
  });
});

describe('audience', () => {
  test('[http-t294] a client with service or tokenProvider is internal, any other external, unless audience says', () => {
    assert.equal(new HttpClient({ baseUrl: 'https://gw' }).audience, 'external');
    assert.equal(
      new HttpClient({ baseUrl: 'https://gw', tokenProvider: () => 't' }).audience,
      'internal',
    );
    assert.equal(
      new HttpClient({ baseUrl: 'https://gw', basicAuth: { user: 'u', password: 'p' } }).audience,
      'external',
    );
    assert.equal(
      new HttpClient({ baseUrl: 'https://gw', signer: () => ({}) }).audience,
      'external',
    );
    assert.equal(
      new HttpClient({ baseUrl: 'https://gw', addressGuard: true }).audience,
      'external',
    );
    assert.equal(
      new HttpClient({ baseUrl: 'https://gw', tokenProvider: () => 't', audience: 'external' })
        .audience,
      'external',
    );
    assert.equal(
      new HttpClient({ baseUrl: 'https://gw', audience: 'internal' }).audience,
      'internal',
    );
    assert.equal(
      testTool.codeOf(
        () => new HttpClient({ baseUrl: 'https://gw', audience: 'partner' as 'internal' }),
      ),
      'leyyo.http.client.invalid-options',
    );
  });

  test('[http-t295] an external client sends none of the context unless asked; an internal one sends it all', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 1000 }).attach();
    const correlationName = correlation.header ?? 'Correlation-Id';
    await asl.$test({ correlationId: 'run-9' }, async () => {
      tenant.set('tenantId', 't-9');
      viaHeader.fromInbound({ via: '1.1 gateway' });
      await new HttpClient({ baseUrl: 'https://vendor' }).get('/a');
      await new HttpClient({ baseUrl: 'https://gw', audience: 'internal' }).get('/b');
      await new HttpClient({ baseUrl: 'https://vendor', shouldSendCorrelationId: true }).get('/c');
      await new HttpClient({ baseUrl: 'https://vendor', shouldPropagate: true }).get('/d');
    });
    const [external, internal, withId, propagated] = fake.sent;
    for (const name of [correlationName, 'baggage', 'Request-Timeout', 'Via']) {
      assert.equal(external?.headers[name], undefined, name);
      assert.notEqual(internal?.headers[name], undefined, name);
    }
    assert.equal(withId?.headers[correlationName], 'run-9');
    assert.notEqual(withId.headers['baggage'], undefined);
    assert.equal(propagated?.headers[correlationName], undefined);
    assert.notEqual(propagated?.headers['Via'], undefined);
  });
});

describe('errors of the remote', () => {
  test('[http-t296] an external client never revives the error a remote answered; it is the class of the status', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 1000 }).attach();
    const answered = { name: 'NotFoundError', message: 'no such order', params: { orderId: 7 } };
    fake.answer = () => jsonReply(404, answered);
    const external = await testTool.rejectionOf(() =>
      new HttpClient({ baseUrl: 'https://vendor' }).get('/x'),
    );
    assert.ok(external instanceof NotFoundError);
    assert.notEqual(external.message, 'no such order');
    assert.equal(external.params['orderId'], undefined);
    testMatch.like(external.sensitive['body'], answered);
    const internal = await testTool.rejectionOf(() =>
      new HttpClient({ baseUrl: 'https://gw', audience: 'internal' }).get('/x'),
    );
    assert.ok(internal instanceof NotFoundError);
    assert.equal(internal.message, 'no such order');
  });

  test('[http-t297] a 401 or 403 of the remote is HttpClientUpstreamError (502) unless passed on; never tried again, never counted by the circuit', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 1000 }).attach();
    let code = 401;
    fake.answer = () =>
      jsonReply(code, { name: 'UnauthorizedError', message: 'token expired', params: {} });
    const vendor = new HttpClient({
      baseUrl: 'https://vendor',
      name: 'vendor',
      retry: { times: 2, delayMs: 1 },
      circuit: { windowSize: 2, minimumCalls: 2, openMs: 60_000 },
    });
    for (const status of [401, 403, 401]) {
      code = status;
      const failed = await testTool.rejectionOf(() => vendor.get('/x'));
      assert.ok(failed instanceof HttpClientUpstreamError, String(status));
      assert.equal(failed.params['status'], status);
      assert.ok(failed instanceof BadGatewayError);
    }
    // One try each, and the circuit stays closed.
    assert.equal(fake.sent.length, 3);
    code = 401;
    await assert.rejects(
      new HttpClient({ baseUrl: 'https://vendor', shouldPassAuthErrors: true }).get('/x'),
      UnauthorizedError,
    );
    await assert.rejects(
      new HttpClient({ baseUrl: 'https://gw', tokenProvider: () => 't' }).get('/x'),
      UnauthorizedError,
    );
    code = 403;
    await assert.rejects(
      new HttpClient({ baseUrl: 'https://gw', audience: 'internal' }).get('/x'),
      ForbiddenError,
    );
    await assert.rejects(
      new HttpClient({
        baseUrl: 'https://gw',
        audience: 'internal',
        shouldPassAuthErrors: false,
      }).get('/x'),
      HttpClientUpstreamError,
    );
    circuits.$testReset();
  });
});

describe('transport policy (common-1660)', () => {
  afterEach(() => {
    transportPolicy.$testReset();
  });

  test('[http-t311] an http:// baseUrl off loopback is refused in production; https and loopback go', () => {
    config.load({ sources: [testTool.source({ DEPLOY_ENV: 'production' })] });
    for (const baseUrl of ['http://gw/orders', 'http://10.0.0.7:8080']) {
      assert.equal(
        testTool.codeOf(() => new HttpClient({ baseUrl, tokenProvider: () => 't' })),
        'leyyo.core.transport.refused',
      );
    }
    for (const baseUrl of ['https://gw/orders', 'http://localhost:7101', 'http://127.0.0.1:8080']) {
      assert.equal(new HttpClient({ baseUrl }).baseUrl, baseUrl);
    }
  });

  test('[http-t312] an http:// baseUrl off loopback is accepted with insecure and a reason, and listed', () => {
    config.load({ sources: [testTool.source({ DEPLOY_ENV: 'production' })] });
    const client = new HttpClient({
      name: 'orders',
      baseUrl: 'http://order-service:8040',
      tokenProvider: () => 't',
      insecure: { reason: 'mTLS by the mesh' },
    });
    assert.equal(client.baseUrl, 'http://order-service:8040');
    testMatch.like(transportPolicy.exceptions(), [
      {
        kind: 'http',
        name: 'orders',
        address: 'http://order-service:8040',
        tls: 'none',
        hasCredentials: true,
        reason: 'mTLS by the mesh',
      },
    ]);
  });

  test('[http-t313] an exception without a reason is refused in production and taken in development', () => {
    config.load({ sources: [testTool.source({ DEPLOY_ENV: 'production' })] });
    const given = { baseUrl: 'http://gw', insecure: { reason: '' } };
    assert.equal(
      testTool.codeOf(() => new HttpClient(given)),
      'leyyo.core.transport.no-reason',
    );
    config.$testReset();
    config.load({ sources: [testTool.source({ DEPLOY_ENV: 'development' })] });
    assert.equal(new HttpClient(given).baseUrl, 'http://gw');
  });
});

describe('a request whose signal is aborted already', () => {
  test('[http-t365] asks for no token, credentials or signature, and sends nothing', async () => {
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 1000 }).attach();
    const asked: string[] = [];
    const signal = AbortSignal.abort();
    const clients = [
      new HttpClient({
        baseUrl: 'https://gw',
        tokenProvider: () => {
          asked.push('token');
          return 't';
        },
      }),
      new HttpClient({
        baseUrl: 'https://gw',
        basicAuth: () => {
          asked.push('basic');
          return { user: 'u', password: 'p' };
        },
      }),
      new HttpClient({
        baseUrl: 'https://gw',
        signer: () => {
          asked.push('signature');
          return {};
        },
      }),
    ];
    for (const client of clients) {
      await assert.rejects(client.get('/a', { signal }), HttpClientCanceledError);
      await assert.rejects(client.stream('GET', '/a', { signal }), HttpClientCanceledError);
    }
    testMatch.same(asked, []);
    assert.equal(fake.sent.length, 0);
    // Canceled because the deadline of the call passed: a time limit, not a cancel.
    const late = AbortSignal.abort(new CallDeadlineError({ timeoutMs: 5 }));
    await assert.rejects(
      new HttpClient({ baseUrl: 'https://gw' }).get('/a', { signal: late }),
      HttpClientTimeoutError,
    );
  });
});
