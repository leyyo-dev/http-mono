import { readFileSync } from 'node:fs';
import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  asl,
  AUTH_TOKEN,
  backgroundWork,
  isolateBackgroundWorkHost,
  BaseError,
  callDeadline,
  callScope,
  callSignal,
  config,
  DeveloperError,
  runInScope,
  ConflictError,
  Logger,
  provider,
  resolveType,
  ServiceUnavailableError,
  systemInfo,
  UnauthorizedError,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import * as http from '@leyyo/http';
import {
  HttpClient,
  HttpClientCanceledError,
  HttpClientTimeoutError,
  HttpClientUpstreamError,
  httpHookTransport,
  OidcAnswerError,
  oidcClientCredentials,
  oidcTokenExchange,
  OidcTokenRefusedError,
  OidcUntrustedDiscoveryError,
  type HookPollResponse,
  type HttpClientReply,
  type HttpClientRequest,
} from '@leyyo/http';
import { FakeHttpClientProvider } from '@leyyo/http/testing';

const json = (status: number, body?: unknown): HttpClientReply =>
  FakeHttpClientProvider.reply(status, body);
const textOf = (request: HttpClientRequest | undefined): string =>
  FakeHttpClientProvider.textOf(request);

const server = (): FakeHttpClientProvider => {
  const fake = FakeHttpClientProvider.create().client({ timeoutMs: 1000 }).attach();
  fake.answer = () => json(204);
  return fake;
};

afterEach(() => {
  provider.$testClear('http-client');
  vi.restoreAllMocks();
});

/** Moves the clock of `Date.now` on by `ms` from now on. */
function later(ms: number): void {
  const now = Date.now();
  vi.spyOn(Date, 'now').mockReturnValue(now + ms);
}

describe('httpHookTransport', () => {
  test('[http-t127] send posts the data to {path}/{channel}', async () => {
    const fake = server();
    const transport = httpHookTransport(new HttpClient({ baseUrl: 'https://registry' }));
    await transport.send('sql.opened', { name: 'main' });
    await httpHookTransport(new HttpClient({ baseUrl: 'https://registry/api' }), {
      path: '/own/hooks/',
    }).send('scheduler.run-finished', { id: 1 });
    assert.equal(fake.sent[0]?.method, 'POST');
    assert.equal(fake.sent[0].url, 'https://registry/leyyo/hooks/sql.opened');
    testMatch.same(JSON.parse(textOf(fake.sent[0])), { name: 'main' });
    assert.equal(fake.sent[1]?.url, 'https://registry/api/own/hooks/scheduler.run-finished');
  });

  test('[http-t128] request posts to {path}/{channel}/request and gives back the answer body', async () => {
    const fake = server();
    fake.answer = (r) => json(200, { echo: JSON.parse(textOf(r)) as unknown });
    const transport = httpHookTransport(new HttpClient({ baseUrl: 'https://registry' }));
    const answer = await transport.request<{ echo: unknown }>('scheduler.state', { job: 'a' });
    assert.equal(fake.sent[0]?.method, 'POST');
    assert.equal(fake.sent[0].url, 'https://registry/leyyo/hooks/scheduler.state/request');
    testMatch.same(answer, { echo: { job: 'a' } });
  });

  test("[http-t129] failures are the client's own errors", async () => {
    const fake = server();
    fake.answer = () => json(401, { error: 'no' });
    const transport = httpHookTransport(new HttpClient({ baseUrl: 'https://registry' }));
    // A 401 of a third party is not passed on: it refused this service, not its caller.
    await assert.rejects(transport.send('sql.opened', {}), HttpClientUpstreamError);
    const internal = httpHookTransport(
      new HttpClient({ baseUrl: 'https://registry', audience: 'internal' }),
    );
    await assert.rejects(internal.request('sql.state'), UnauthorizedError);
  });

  test('[http-t130] consume polls with the cursor, calls the handler per item in order, and stops', async () => {
    const fake = server();
    const pages: HookPollResponse[] = [
      { items: [{ n: 1 }, { n: 2 }], cursor: 'c2' },
      { items: [] },
      { items: [{ n: 3 }], cursor: 'c3' },
    ];
    fake.answer = () => json(200, pages.shift() ?? { items: [] });
    const transport = httpHookTransport(new HttpClient({ baseUrl: 'https://registry' }), {
      pollMs: 10,
      group: 'billing',
      instance: 'pod-1',
    });
    const seen: unknown[] = [];
    const stop = await transport.consume(
      'scheduler.pause-job',
      (data) => {
        seen.push(data);
        return Promise.resolve();
      },
      { mode: 'broadcast' },
    );
    // wait for the condition, not a fixed time: a loaded machine runs the 10 ms polls late
    for (let waited = 0; waited < 2000 && fake.sent.length < 4; waited += 10) {
      await testTool.settle(10);
    }
    await stop();
    const count = fake.sent.length;
    await testTool.settle(40);
    testMatch.same(seen, [{ n: 1 }, { n: 2 }, { n: 3 }]);
    assert.equal(fake.sent.length, count);
    assert.equal(fake.sent[0]?.method, 'GET');
    const base = 'https://registry/leyyo/hooks/scheduler.pause-job?mode=broadcast&group=billing';
    assert.equal(fake.sent[0].url, `${base}&instance=pod-1`);
    assert.equal(fake.sent[1]?.url, `${base}&instance=pod-1&after=c2`);
    assert.equal(fake.sent[2]?.url, `${base}&instance=pod-1&after=c2`);
    assert.equal(fake.sent[3]?.url, `${base}&instance=pod-1&after=c3`);
  });

  test('[http-t131] a failed poll or handler is logged and polling goes on', async () => {
    const fake = server();
    let calls = 0;
    fake.answer = () => {
      calls++;
      return calls === 1 ? json(503, undefined) : json(200, { items: ['a', 'b'], cursor: 'x' });
    };
    const transport = httpHookTransport(new HttpClient({ baseUrl: 'https://registry' }), {
      pollMs: 10,
      group: 'billing',
      instance: 'pod-1',
    });
    const seen: unknown[] = [];
    const stop = await transport.consume(
      'scheduler.trigger-job',
      (data) => {
        if (data === 'a') {
          return Promise.reject(new UnauthorizedError());
        }
        seen.push(data);
        return Promise.resolve();
      },
      { mode: 'broadcast' },
    );
    // wait for the condition, not a fixed time: a loaded machine runs the 10 ms polls late
    for (
      let waited = 0;
      waited < 2000 && (seen.length === 0 || fake.sent.length < 3);
      waited += 10
    ) {
      await testTool.settle(10);
    }
    await stop();
    assert.ok(seen.length > 0);
    assert.equal(
      seen.every((d) => d === 'b'),
      true,
    );
    const base = 'https://registry/leyyo/hooks/scheduler.trigger-job?mode=broadcast&group=billing';
    assert.equal(fake.sent[1]?.url, `${base}&instance=pod-1`);
    assert.equal(fake.sent[2]?.url, `${base}&instance=pod-1&after=x`);
  });

  test('[http-t132] channels and options are checked', async () => {
    const client = new HttpClient({ baseUrl: 'https://registry' });
    assert.equal(
      testTool.codeOf(() => httpHookTransport(client, { path: 'leyyo/hooks?x' })),
      'leyyo.http.hook.invalid-options',
    );
    assert.equal(
      testTool.codeOf(() => httpHookTransport(client, { pollMs: 0 })),
      'leyyo.http.hook.invalid-options',
    );
    const transport = httpHookTransport(client);
    await assert.rejects(
      transport.send('../admin', {}),
      testMatch.error({
        code: 'leyyo.http.hook.invalid-channel',
      }),
    );
    await assert.rejects(
      transport.send('Sql.Opened', {}),
      testMatch.error({
        code: 'leyyo.http.hook.invalid-channel',
      }),
    );
  });

  test('[http-t133] a client without the correlation id sends nothing of the context', async () => {
    const fake = server();
    const transport = httpHookTransport(
      new HttpClient({ baseUrl: 'https://registry', shouldSendCorrelationId: false }),
    );
    await asl.$test({ correlationId: 'work-1' }, async () => {
      await transport.send('sql.opened', {});
    });
    assert.ok(!Object.values(fake.sent[0]?.headers ?? {}).includes('work-1'));
    assert.equal(fake.sent[0]?.headers['baggage'], undefined);
  });

  test('[http-t134] a shared poll sends mode, group and instance, and never a cursor', async () => {
    const fake = server();
    let calls = 0;
    fake.answer = () => {
      calls++;
      return json(200, calls === 1 ? { items: ['a'], cursor: 'c1' } : { items: [] });
    };
    const transport = httpHookTransport(new HttpClient({ baseUrl: 'https://registry' }), {
      pollMs: 10,
      group: 'billing-service',
      instance: 'billing-service-7d9f-x2k',
    });
    const seen: unknown[] = [];
    const stop = await transport.consume('scheduler.trigger-job', (data) => {
      seen.push(data);
      return Promise.resolve();
    });
    await testTool.settle(50);
    await stop();
    const shared =
      'https://registry/leyyo/hooks/scheduler.trigger-job' +
      '?mode=shared&group=billing-service&instance=billing-service-7d9f-x2k&ack=on';
    testMatch.same(seen, ['a']);
    assert.ok(fake.sent.length > 1);
    for (const request of fake.sent) {
      assert.equal(request.method, 'GET');
      assert.equal(request.url, shared);
    }
  });

  test('[http-t135] a broadcast poll keeps its own cursor; the instance is the host name by default', async () => {
    const fake = server();
    fake.answer = () => json(200, { items: [], cursor: 'c9' });
    const transport = httpHookTransport(new HttpClient({ baseUrl: 'https://registry' }), {
      pollMs: 10,
      group: 'billing-service',
    });
    const stop = await transport.consume('scheduler.cancel-run', () => Promise.resolve(), {
      mode: 'broadcast',
    });
    await testTool.settle(30);
    await stop();
    const instance = systemInfo.instance.toLowerCase().replace(/[^a-z0-9-]/g, '-');
    const base =
      'https://registry/leyyo/hooks/scheduler.cancel-run?mode=broadcast&group=billing-service' +
      `&instance=${encodeURIComponent(instance)}`;
    assert.equal(fake.sent[0]?.url, base);
    assert.equal(fake.sent[1]?.url, `${base}&after=c9`);
  });

  test('[http-t136] group, instance and mode are checked', async () => {
    const client = new HttpClient({ baseUrl: 'https://registry' });
    assert.equal(
      testTool.codeOf(() => httpHookTransport(client, { group: 'Billing' })),
      'leyyo.http.hook.invalid-options',
    );
    assert.equal(
      testTool.codeOf(() => httpHookTransport(client, { instance: 'pod_1' })),
      'leyyo.http.hook.invalid-options',
    );
    const transport = httpHookTransport(client, { group: 'billing' });
    await assert.rejects(
      transport.consume('sql.opened', () => Promise.resolve(), {
        mode: 'all' as unknown as 'shared',
      }),
      testMatch.error({ code: 'leyyo.http.hook.invalid-options' }),
    );
  });

  test('[http-t137] a refusal of the other side rejects the request with the revived class', async () => {
    const fake = server();
    fake.answer = () =>
      json(409, {
        name: 'ConflictError',
        message: 'the job is running',
        params: { job: 'nightly' },
      });
    const transport = httpHookTransport(
      new HttpClient({ baseUrl: 'https://registry', audience: 'internal' }),
    );
    const failed = await testTool.rejectionOf(
      transport.request('scheduler.trigger-job', { job: 'nightly' }),
    );
    assert.ok(failed instanceof ConflictError);
    assert.equal(failed.message, 'the job is running');
    testMatch.like(failed.params, { job: 'nightly' });
  });

  test('[http-t138] stop waits for a hung handler at most stopTimeoutMs, and says so once', async () => {
    const fake = server();
    fake.answer = () => json(200, { items: ['stuck'] });
    const lines: unknown[][] = [];
    // `error` is a getter that gives the method; typed as a plain property to spy on its getter.
    const proto = Logger.prototype as unknown as { readonly error: unknown };
    vi.spyOn(proto, 'error', 'get').mockReturnValue((...args: unknown[]) => {
      lines.push(args);
    });
    const transport = httpHookTransport(new HttpClient({ baseUrl: 'https://registry' }), {
      group: 'billing',
      instance: 'pod-1',
      stopTimeoutMs: 50,
    });
    let isCalled = false;
    const stop = await transport.consume('scheduler.trigger-job', () => {
      isCalled = true;
      return new Promise<void>(() => undefined);
    });
    await vi.waitFor(() => {
      assert.equal(isCalled, true);
    });
    const started = performance.now();
    await Promise.all([stop(), stop()]);
    assert.ok(performance.now() - started < 1000);
    const said = lines.filter(
      (l) => l[0] === 'a hook handler did not end in time; the consume stopped without it',
    );
    assert.equal(said.length, 1);
    testMatch.like(said[0]?.[1], { channel: 'scheduler.trigger-job', stopTimeoutMs: 50 });
    for (const stopTimeoutMs of [0, 1.5]) {
      assert.equal(
        testTool.codeOf(() =>
          httpHookTransport(new HttpClient({ baseUrl: 'https://registry' }), { stopTimeoutMs }),
        ),
        'leyyo.http.hook.invalid-options',
      );
    }
  });

  test('[http-t139] a failing shared handler is tried again handlerRetries times, then the item is logged at error as lost', async () => {
    const fake = server();
    let polls = 0;
    fake.answer = () => {
      polls++;
      return json(200, { items: polls === 1 ? ['bad', 'flaky', 'good'] : [] });
    };
    const errors: unknown[][] = [];
    const proto = Logger.prototype as unknown as { readonly error: unknown };
    vi.spyOn(proto, 'error', 'get').mockReturnValue((...args: unknown[]) => {
      errors.push(args);
    });
    const transport = httpHookTransport(new HttpClient({ baseUrl: 'https://registry' }), {
      pollMs: 10,
      group: 'billing',
      instance: 'pod-1',
      handlerRetries: 1,
    });
    const tries: unknown[] = [];
    const seen: unknown[] = [];
    let flaky = 0;
    const stop = await transport.consume('scheduler.trigger-job', (data) => {
      tries.push(data);
      if (data === 'bad' || (data === 'flaky' && flaky++ === 0)) {
        return Promise.reject(new UnauthorizedError());
      }
      seen.push(data);
      return Promise.resolve();
    });
    await vi.waitFor(() => {
      testMatch.same(seen, ['flaky', 'good']);
    });
    await stop();
    testMatch.same(tries, ['bad', 'bad', 'flaky', 'flaky', 'good']);
    const lost = errors.filter((l) => l[0] === 'a hook handler failed; the shared item is lost');
    assert.equal(lost.length, 1);
    assert.ok(lost[0]?.[1] instanceof UnauthorizedError);
    testMatch.like(lost[0][2], { channel: 'scheduler.trigger-job' });
    for (const handlerRetries of [-1, 1.5]) {
      assert.equal(
        testTool.codeOf(() =>
          httpHookTransport(new HttpClient({ baseUrl: 'https://registry' }), { handlerRetries }),
        ),
        'leyyo.http.hook.invalid-options',
      );
    }
  });

  test('[http-t140] a stop in the middle of a shared batch lets its items run; a broadcast one skips them', async () => {
    for (const mode of ['shared', 'broadcast'] as const) {
      provider.$testClear('http-client');
      const fake = server();
      fake.answer = () => json(200, { items: ['a', 'b', 'c'] });
      const transport = httpHookTransport(new HttpClient({ baseUrl: 'https://registry' }), {
        pollMs: 1000,
        group: 'billing',
        instance: 'pod-1',
      });
      const seen: unknown[] = [];
      let release: () => void = () => undefined;
      const first = new Promise<void>((resolve) => {
        release = resolve;
      });
      const stop = await transport.consume(
        'scheduler.trigger-job',
        async (data) => {
          seen.push(data);
          if (data === 'a') {
            await first;
          }
        },
        { mode },
      );
      await vi.waitFor(() => {
        assert.equal(seen.length, 1);
      });
      const stopping = stop();
      release();
      await stopping;
      testMatch.same(seen, mode === 'shared' ? ['a', 'b', 'c'] : ['a'], mode);
    }
  });

  test('[http-t141] a poll answered with null or a string is logged and polling goes on, never an unhandled rejection', async () => {
    const fake = server();
    const answers = [json(200, null), json(200, 'items'), json(200, { items: ['a'] })];
    fake.answer = () => answers.shift() ?? json(200, { items: [] });
    const warnings: unknown[][] = [];
    const proto = Logger.prototype as unknown as { readonly warn: unknown };
    vi.spyOn(proto, 'warn', 'get').mockReturnValue((...args: unknown[]) => {
      warnings.push(args);
    });
    const transport = httpHookTransport(new HttpClient({ baseUrl: 'https://registry' }), {
      pollMs: 10,
      group: 'billing',
      instance: 'pod-1',
    });
    const seen: unknown[] = [];
    const stop = await transport.consume('scheduler.trigger-job', (data) => {
      seen.push(data);
      return Promise.resolve();
    });
    await vi.waitFor(() => {
      testMatch.same(seen, ['a']);
    });
    await stop();
    const said = warnings.filter((l) => l[0] === 'a hook channel answered without items');
    assert.equal(said.length, 2);
  });

  test('[http-t142] a handler that stops its own consume returns at once; no later poll reaches it', async () => {
    for (const mode of ['shared', 'broadcast'] as const) {
      provider.$testClear('http-client');
      const fake = server();
      fake.answer = () => json(200, { items: ['a'] });
      const transport = httpHookTransport(new HttpClient({ baseUrl: 'https://registry' }), {
        pollMs: 10,
        group: 'billing',
        instance: 'pod-1',
        stopTimeoutMs: 2000,
      });
      const seen: unknown[] = [];
      let stopMs = -1;
      let stop: () => Promise<void> = () => Promise.resolve();
      stop = await transport.consume(
        'scheduler.trigger-job',
        async (data) => {
          seen.push(data);
          const started = performance.now();
          await stop();
          stopMs = performance.now() - started;
        },
        { mode },
      );
      await vi.waitFor(() => {
        assert.ok(stopMs >= 0);
      });
      assert.ok(stopMs < 500, `${mode}: ${String(stopMs)}`);
      const polls = fake.sent.length;
      await testTool.settle(60);
      assert.equal(fake.sent.length, polls, mode);
      testMatch.same(seen, ['a'], mode);
      // A stop from outside afterwards waits for nothing and ends.
      await stop();
    }
  });

  test('[http-t143] pollMs and stopTimeoutMs above the longest timer are refused', () => {
    for (const option of ['pollMs', 'stopTimeoutMs'] as const) {
      assert.equal(
        testTool.codeOf(() =>
          httpHookTransport(new HttpClient({ baseUrl: 'https://registry' }), {
            [option]: 2_147_483_648,
          }),
        ),
        'leyyo.http.hook.invalid-options',
        option,
      );
    }
  });

  test('[http-t144] a shared poll asks for acknowledgement; the items whose handler ran are acknowledged after the batch, a failed one is left to the server', async () => {
    const fake = server();
    let polls = 0;
    fake.answer = (request) => {
      if (request.method === 'POST') {
        return json(204);
      }
      polls++;
      return json(
        200,
        polls === 1 ? { items: ['ok-1', 'bad', 'ok-2'], ids: ['7', '8', '9'] } : { items: [] },
      );
    };
    const warnings: unknown[][] = [];
    const proto = Logger.prototype as unknown as { readonly warn: unknown };
    vi.spyOn(proto, 'warn', 'get').mockReturnValue((...args: unknown[]) => {
      warnings.push(args);
    });
    const transport = httpHookTransport(new HttpClient({ baseUrl: 'https://registry' }), {
      pollMs: 10,
      group: 'billing',
      instance: 'pod-1',
      handlerRetries: 0,
    });
    const stop = await transport.consume('scheduler.trigger-job', (data) =>
      data === 'bad' ? Promise.reject(new UnauthorizedError()) : Promise.resolve(),
    );
    await vi.waitFor(() => {
      assert.ok(fake.sent.some((r) => r.method === 'POST'));
    });
    await stop();
    const acks = fake.sent.filter((r) => r.method === 'POST');
    assert.equal(acks.length, 1);
    assert.equal(acks[0]?.url, 'https://registry/leyyo/hooks/scheduler.trigger-job/ack');
    testMatch.same(JSON.parse(textOf(acks[0])), {
      group: 'billing',
      instance: 'pod-1',
      ids: ['7', '9'],
    });
    assert.ok(
      warnings.some(
        (l) => l[0] === 'a hook handler failed; the server gives the item again after its lease',
      ),
    );
  });

  test('[http-t145] a broadcast poll asks for no acknowledgement; an answer without ids acknowledges nothing', async () => {
    const fake = server();
    fake.answer = () => json(200, { items: ['a'], ids: ['1'] });
    const transport = httpHookTransport(new HttpClient({ baseUrl: 'https://registry' }), {
      pollMs: 10,
      group: 'billing',
      instance: 'pod-1',
    });
    const stopBroadcast = await transport.consume('scheduler.cancel-run', () => Promise.resolve(), {
      mode: 'broadcast',
    });
    await vi.waitFor(() => {
      assert.ok(fake.sent.length > 1);
    });
    await stopBroadcast();
    assert.ok(fake.sent.every((r) => r.method === 'GET' && !r.url.includes('ack=')));
    fake.answer = () => json(200, { items: ['a'] });
    const before = fake.sent.length;
    const stopShared = await transport.consume('scheduler.trigger-job', () => Promise.resolve());
    await vi.waitFor(() => {
      assert.ok(fake.sent.length > before + 1);
    });
    await stopShared();
    assert.ok(fake.sent.slice(before).every((r) => r.method === 'GET'));
  });

  test('[http-t319] the wait between two polls runs on backgroundWork: on an isolate the next poll is due at runDue', async () => {
    const fake = server();
    let calls = 0;
    fake.answer = () => {
      calls++;
      return json(200, { items: [] });
    };
    backgroundWork.use(isolateBackgroundWorkHost);
    const transport = httpHookTransport(new HttpClient({ baseUrl: 'https://registry' }), {
      pollMs: 60_000,
      group: 'billing-service',
      instance: 'billing-service-7d9f-x2k',
    });
    const stop = await transport.consume('scheduler.trigger-job', () => Promise.resolve());
    try {
      await testTool.settle(20);
      // No timer of Node.js runs the wait: only the host of backgroundWork does.
      assert.equal(calls, 1);
      await backgroundWork.runDue(new Date(Date.now() + 61_000));
      await testTool.settle(20);
      assert.equal(calls, 2);
    } finally {
      await stop();
      backgroundWork.$testReset();
    }
  });
});

describe('oidcClientCredentials', () => {
  const ISSUER = 'https://idp.example/realms/leyyo';
  const TOKEN_URL = 'https://idp.example/realms/leyyo/protocol/openid-connect/token';

  /** An identity provider: discovery and tokens `t1`, `t2`, ... */
  const idp = (expiresIn = 3600): FakeHttpClientProvider => {
    const fake = server();
    let issued = 0;
    fake.answer = async (r) => {
      if (r.url === `${ISSUER}/.well-known/openid-configuration`) {
        return json(200, { issuer: ISSUER, token_endpoint: TOKEN_URL });
      }
      if (r.url === TOKEN_URL && r.method === 'POST') {
        await testTool.settle(5);
        issued++;
        return json(200, {
          access_token: `t${String(issued)}`,
          token_type: 'Bearer',
          expires_in: expiresIn,
        });
      }
      return json(404, undefined);
    };
    return fake;
  };
  const tokenCalls = (fake: FakeHttpClientProvider): HttpClientRequest[] =>
    fake.sent.filter((r) => r.url === TOKEN_URL);

  test('[http-t146] discovers the token endpoint once and posts the grant with Basic auth', async () => {
    const fake = idp();
    const token = oidcClientCredentials({
      issuer: `${ISSUER}/`,
      clientId: 'svc:a',
      clientSecret: 's e/c',
      scope: 'hooks.write hooks.read',
      audience: 'registry',
    });
    assert.equal(await token(), 't1');
    const request = tokenCalls(fake)[0];
    assert.equal(fake.sent[0]?.url, `${ISSUER}/.well-known/openid-configuration`);
    assert.equal(request?.headers['Content-Type'], 'application/x-www-form-urlencoded');
    testMatch.same(Object.fromEntries(new URLSearchParams(textOf(request))), {
      grant_type: 'client_credentials',
      scope: 'hooks.write hooks.read',
      audience: 'registry',
    });
    assert.equal(
      request.headers['Authorization'],
      `Basic ${Buffer.from('svc%3Aa:s+e%2Fc').toString('base64')}`,
    );
  });

  test('[http-t330] clientAuth post sends the id and the secret in the form body, never in Basic', async () => {
    const fake = idp();
    const token = oidcClientCredentials({
      tokenUrl: TOKEN_URL,
      clientId: 'svc:a',
      clientSecret: 's e/c',
      clientAuth: 'post',
      scope: 'sms',
    });
    assert.equal(await token(), 't1');
    const request = tokenCalls(fake)[0];
    testMatch.same(Object.fromEntries(new URLSearchParams(textOf(request))), {
      grant_type: 'client_credentials',
      scope: 'sms',
      client_id: 'svc:a',
      client_secret: 's e/c',
    });
    assert.equal(request?.headers['Authorization'], undefined);
    assert.equal(
      testTool.codeOf(() =>
        oidcClientCredentials({
          tokenUrl: TOKEN_URL,
          clientId: 'a',
          clientSecret: 'b',
          clientAuth: 'body' as 'post',
        }),
      ),
      'leyyo.http.oidc.invalid-options',
    );
  });

  test('[http-t401] fields are read at every call and go into the form; a token is kept per set of values', async () => {
    const fake = idp();
    let org: string | undefined = 'acme';
    const token = oidcClientCredentials({
      tokenUrl: TOKEN_URL,
      clientId: 'a',
      clientSecret: 'b',
      fields: () => ({ organization: org, empty: '' }),
    });
    assert.equal(await token(), 't1');
    assert.equal(await token(), 't1');
    org = 'velo';
    assert.equal(await token(), 't2');
    org = undefined;
    assert.equal(await token(), 't3');
    org = 'acme';
    assert.equal(await token(), 't1');
    testMatch.same(
      tokenCalls(fake).map((r) => textOf(r)),
      [
        'organization=acme&grant_type=client_credentials',
        'organization=velo&grant_type=client_credentials',
        'grant_type=client_credentials',
      ],
    );
  });

  test('[http-t402] a field the provider sends itself is refused, and nothing is sent', () => {
    const fake = idp();
    for (const name of ['grant_type', 'scope', 'audience', 'client_secret', 'subject_token']) {
      const token = oidcClientCredentials({
        tokenUrl: TOKEN_URL,
        clientId: 'a',
        clientSecret: 'b',
        fields: () => ({ [name]: 'x' }),
      });
      assert.equal(
        testTool.codeOf(() => token()),
        'leyyo.http.oidc.reserved-field',
      );
    }
    assert.equal(fake.sent.length, 0);
  });

  test('[http-t147] the token is cached, and renewed earlyRefreshMs before it expires', async () => {
    const fake = idp(60);
    const token = oidcClientCredentials({
      tokenUrl: TOKEN_URL,
      clientId: 'svc',
      clientSecret: 'secret',
      earlyRefreshMs: 20_000,
    });
    assert.equal(await token(), 't1');
    assert.equal(await token(), 't1');
    assert.equal(tokenCalls(fake).length, 1);
    later(39_000);
    assert.equal(await token(), 't1');
    later(1_001);
    assert.equal(await token(), 't2');
    assert.equal(tokenCalls(fake).length, 2);
    assert.equal(
      fake.sent.some((r) => r.url.includes('.well-known')),
      false,
    );
  });

  test('[http-t148] concurrent callers share one request', async () => {
    const fake = idp();
    const token = oidcClientCredentials({ issuer: ISSUER, clientId: 'svc', clientSecret: 'x' });
    const tokens = await Promise.all([token(), token(), token()]);
    testMatch.same(tokens, ['t1', 't1', 't1']);
    assert.equal(tokenCalls(fake).length, 1);
    assert.equal(fake.sent.filter((r) => r.url.includes('.well-known')).length, 1);
  });

  test('[http-t149] a refusal is OidcTokenRefusedError, and the next call tries again', async () => {
    const fake = server();
    let calls = 0;
    fake.answer = () => {
      calls++;
      return calls === 1
        ? json(401, { error: 'invalid_client' })
        : json(200, { access_token: 'ok', expires_in: 60 });
    };
    const token = oidcClientCredentials({
      tokenUrl: TOKEN_URL,
      clientId: 'svc',
      clientSecret: 'x',
    });
    const failed = await testTool.rejectionOf(() => token());
    assert.ok(failed instanceof OidcTokenRefusedError);
    testMatch.like(failed.params, {
      tokenUrl: TOKEN_URL,
      clientId: 'svc',
      status: 401,
    });
    assert.equal(await token(), 'ok');
  });

  test('[http-t150] an answer without token_endpoint or access_token is OidcAnswerError', async () => {
    const fake = server();
    fake.answer = (r) => (r.method === 'GET' ? json(200, { issuer: ISSUER }) : json(200, {}));
    await assert.rejects(
      Promise.resolve(
        oidcClientCredentials({ issuer: ISSUER, clientId: 'a', clientSecret: 'b' })(),
      ),
      testMatch.error({ name: 'OidcAnswerError', params: { field: 'token_endpoint' } }),
    );
    await assert.rejects(
      Promise.resolve(
        oidcClientCredentials({ tokenUrl: TOKEN_URL, clientId: 'a', clientSecret: 'b' })(),
      ),
      OidcAnswerError,
    );
  });

  test('[http-t151] options are checked', () => {
    assert.equal(
      testTool.codeOf(() => oidcClientCredentials({ clientId: 'a', clientSecret: 'b' })),
      'leyyo.http.oidc.invalid-options',
    );
    assert.equal(
      testTool.codeOf(() =>
        oidcClientCredentials({ issuer: 'idp', clientId: 'a', clientSecret: 'b' }),
      ),
      'leyyo.http.oidc.invalid-options',
    );
    assert.equal(
      testTool.codeOf(() =>
        oidcClientCredentials({
          tokenUrl: TOKEN_URL,
          clientId: 'a',
          clientSecret: 'b',
          earlyRefreshMs: -1,
        }),
      ),
      'leyyo.http.oidc.invalid-options',
    );
  });

  test('[http-t152] it plugs into tokenProvider; the token requests carry nothing of the context', async () => {
    const fake = idp();
    fake.answer = ((inner) => (r: HttpClientRequest) =>
      r.url.startsWith('https://registry') ? json(204, undefined) : inner(r))(fake.answer);
    const client = new HttpClient({
      baseUrl: 'https://registry',
      shouldSendCorrelationId: false,
      tokenProvider: oidcClientCredentials({ issuer: ISSUER, clientId: 'a', clientSecret: 'b' }),
    });
    await asl.$test({ correlationId: 'work-2' }, async () => {
      await httpHookTransport(client).send('sql.opened', {});
    });
    const hook = fake.sent.find((r) => r.url.startsWith('https://registry'));
    assert.equal(hook?.headers['Authorization'], 'Bearer t1');
    for (const request of fake.sent) {
      assert.ok(!Object.values(request.headers).includes('work-2'));
    }
  });

  test('[http-t153] a token endpoint that cannot be reached or does not answer is no refusal', async () => {
    const fake = server();
    const token = oidcClientCredentials({
      tokenUrl: TOKEN_URL,
      clientId: 'svc',
      clientSecret: 'x',
    });
    fake.answer = (r) => {
      throw new http.HttpClientNetworkError({ method: r.method, url: r.url });
    };
    const down: unknown = await testTool.rejectionOf(() => token());
    assert.ok(down instanceof http.HttpClientNetworkError);
    assert.ok(!(down instanceof OidcTokenRefusedError));
    fake.answer = (r) => {
      throw new http.HttpClientTimeoutError({ method: r.method, url: r.url, timeoutMs: 1000 });
    };
    const late: unknown = await testTool.rejectionOf(() => token());
    assert.ok(late instanceof http.HttpClientTimeoutError);
    assert.ok(!(late instanceof OidcTokenRefusedError));
  });

  test('[http-t154] a refusal or an answer without a token is not tried again by retry', async () => {
    const fake = server();
    let answer: HttpClientReply = json(401, { error: 'invalid_client' });
    fake.answer = (r) => (r.url.startsWith('https://registry') ? json(204, undefined) : answer);
    const client = new HttpClient({
      baseUrl: 'https://registry',
      retry: { times: 3, delayMs: 1 },
      tokenProvider: oidcClientCredentials({
        tokenUrl: TOKEN_URL,
        clientId: 'a',
        clientSecret: 'b',
      }),
    });
    await assert.rejects(client.get('/x'), OidcTokenRefusedError);
    assert.equal(tokenCalls(fake).length, 1);
    answer = json(200, {});
    await assert.rejects(client.get('/x'), OidcAnswerError);
    assert.equal(tokenCalls(fake).length, 2);
    assert.equal(
      fake.sent.some((r) => r.url.startsWith('https://registry')),
      false,
    );
  });

  test('[http-t155] a 5xx of the token endpoint keeps its class and is tried again; a 4xx is not', async () => {
    const fake = server();
    const answers = [json(503, undefined), json(502, undefined)];
    fake.answer = (r) => {
      if (r.url.startsWith('https://registry')) {
        return json(204, undefined);
      }
      return answers.shift() ?? json(200, { access_token: 'ok', expires_in: 60 });
    };
    const client = new HttpClient({
      baseUrl: 'https://registry',
      retry: { times: 3, delayMs: 1 },
      tokenProvider: oidcClientCredentials({
        tokenUrl: TOKEN_URL,
        clientId: 'a',
        clientSecret: 'b',
      }),
    });
    assert.equal((await client.get('/x')).status, 204);
    assert.equal(tokenCalls(fake).length, 3);
    const alone = oidcClientCredentials({ tokenUrl: TOKEN_URL, clientId: 'a', clientSecret: 'b' });
    answers.push(json(503, undefined));
    const down: unknown = await testTool.rejectionOf(() => alone());
    assert.ok(down instanceof ServiceUnavailableError);
    assert.ok(!(down instanceof OidcTokenRefusedError));
    for (const status of [400, 403]) {
      answers.push(json(status, { error: 'invalid_client' }));
      const refused: unknown = await testTool.rejectionOf(() => alone());
      assert.ok(refused instanceof OidcTokenRefusedError);
      assert.equal(refused.params['status'], status);
    }
  });

  test('[http-t321] a discovery that is not trusted is never tried again, also with retry', async () => {
    const fake = server();
    fake.answer = (r) =>
      r.url.startsWith('https://registry')
        ? json(204, undefined)
        : json(200, { issuer: 'https://evil.example', token_endpoint: TOKEN_URL });
    const client = new HttpClient({
      baseUrl: 'https://registry',
      retry: { times: 3, delayMs: 1 },
      tokenProvider: oidcClientCredentials({ issuer: ISSUER, clientId: 'a', clientSecret: 'b' }),
    });
    await assert.rejects(client.get('/x'), OidcUntrustedDiscoveryError);
    assert.equal(fake.sent.filter((r) => r.url.includes('.well-known')).length, 1);
    assert.equal(
      fake.sent.some((r) => r.method === 'POST' || r.url.startsWith('https://registry')),
      false,
    );
  });

  test('[http-t156] a discovery document is trusted only with its issuer and a token endpoint on its origin', async () => {
    const fake = server();
    let document: Record<string, unknown> = {};
    fake.answer = (r) =>
      r.method === 'GET' ? json(200, document) : json(200, { access_token: 'ok', expires_in: 60 });
    const ask = (tokenOrigins?: string[]): Promise<string | undefined> =>
      Promise.resolve(
        oidcClientCredentials({
          issuer: ISSUER,
          clientId: 'a',
          clientSecret: 'b',
          ...(tokenOrigins === undefined ? {} : { tokenOrigins }),
        })(),
      );
    const untrusted = async (field: string, tokenOrigins?: string[]): Promise<void> => {
      const failed = await testTool.rejectionOf(() => ask(tokenOrigins));
      assert.ok(failed instanceof OidcUntrustedDiscoveryError);
      testMatch.like(failed.params, { field });
    };
    document = { issuer: 'https://evil.example', token_endpoint: TOKEN_URL };
    await untrusted('issuer');
    document = { token_endpoint: TOKEN_URL };
    await untrusted('issuer');
    document = { issuer: ISSUER, token_endpoint: 'https://evil.example/token' };
    await untrusted('token_endpoint');
    document = { issuer: ISSUER, token_endpoint: 'http://idp.example/realms/leyyo/token' };
    await untrusted('token_endpoint');
    // The secret never went to an endpoint that is not trusted.
    assert.equal(fake.sent.filter((r) => r.method === 'POST').length, 0);
    document = { issuer: `${ISSUER}/`, token_endpoint: 'https://tokens.example/token' };
    await untrusted('token_endpoint');
    assert.equal(await ask(['https://tokens.example']), 'ok');
    document = { issuer: ISSUER, token_endpoint: TOKEN_URL };
    assert.equal(await ask(), 'ok');
    assert.equal(
      testTool.codeOf(() =>
        oidcClientCredentials({
          issuer: ISSUER,
          clientId: 'a',
          clientSecret: 'b',
          tokenOrigins: ['https://tokens.example/path'],
        }),
      ),
      'leyyo.http.oidc.invalid-options',
    );
  });

  test('[http-t157] an http issuer or token URL is refused outside a local run; loopback is taken', async () => {
    const fake = server();
    fake.answer = () => json(200, { access_token: 'ok', expires_in: 60 });
    const insecure = oidcClientCredentials({
      tokenUrl: 'http://idp.example/token',
      clientId: 'a',
      clientSecret: 'b',
    });
    const failed = await testTool.rejectionOf(() => Promise.resolve(insecure()));
    testMatch.like(failed, { code: 'leyyo.http.oidc.insecure-url' });
    const fromIssuer = oidcClientCredentials({
      issuer: 'http://idp.example',
      clientId: 'a',
      clientSecret: 'b',
    });
    testMatch.like(await testTool.rejectionOf(() => Promise.resolve(fromIssuer())), {
      code: 'leyyo.http.oidc.insecure-url',
    });
    assert.equal(fake.sent.length, 0);
    const local = oidcClientCredentials({
      tokenUrl: 'http://127.0.0.1:8080/token',
      clientId: 'a',
      clientSecret: 'b',
    });
    assert.equal(await local(), 'ok');
  });

  test('[http-t158] expires_in is taken between 30 seconds and 24 hours; early refresh at most half of it', async () => {
    const fake = server();
    let expiresIn: unknown = -5;
    fake.answer = () =>
      json(200, { access_token: `t${String(fake.sent.length)}`, expires_in: expiresIn });
    const token = oidcClientCredentials({ tokenUrl: TOKEN_URL, clientId: 'a', clientSecret: 'b' });
    // A negative lifetime is 30 seconds, renewed after 15: no storm of requests.
    assert.equal(await token(), 't1');
    assert.equal(await token(), 't1');
    later(14_000);
    assert.equal(await token(), 't1');
    later(15_001);
    assert.equal(await token(), 't2');
    vi.restoreAllMocks();
    // A lifetime of 100 years is 24 hours.
    expiresIn = 100 * 365 * 24 * 3600;
    const long = oidcClientCredentials({ tokenUrl: TOKEN_URL, clientId: 'a', clientSecret: 'b' });
    assert.equal(await long(), 't3');
    later(24 * 3600 * 1000 - 60_001);
    assert.equal(await long(), 't3');
    later(24 * 3600 * 1000 - 59_000);
    assert.equal(await long(), 't4');
  });
});

describe('texts', () => {
  test('[http-t159] every exported error class has its en text', () => {
    const texts = JSON.parse(
      readFileSync(new URL('../src/assets/i18n/en.json', import.meta.url), 'utf8'),
    ) as Record<string, Record<string, string>>;
    const names = Object.entries(http)
      .filter(([, value]) => typeof value === 'function' && value.prototype instanceof BaseError)
      .map(([name]) => name);
    assert.ok(names.includes('OidcTokenRefusedError'));
    for (const name of names) {
      assert.equal(typeof texts['leyyo.http.error']?.[name], 'string', name);
    }
  });

  test('[http-t160] every value of every literal is registered under its FQN and has its en text', () => {
    const texts = JSON.parse(
      readFileSync(new URL('../src/assets/i18n/en.json', import.meta.url), 'utf8'),
    ) as Record<string, Record<string, string>>;
    const literals: [string, readonly string[]][] = [
      ['leyyo.http.HttpMethod', http.HttpMethodItems],
    ];
    for (const [fqn, items] of literals) {
      assert.equal(resolveType(fqn).name, fqn, fqn);
      testMatch.same(Object.keys(texts[fqn] ?? {}).sort(), [...items].sort(), fqn);
    }
  });
});

describe('oidcTokenExchange', () => {
  const TOKEN_URL = 'https://idp.velo.example/realms/velo/protocol/openid-connect/token';

  /** An identity provider that exchanges `<subject>` for `<subject>@<audience>#<n>`. */
  const idp = (status = 200): FakeHttpClientProvider => {
    const fake = server();
    let issued = 0;
    fake.answer = async (r) => {
      await testTool.settle(5);
      if (status !== 200) {
        return json(status, { error: 'unauthorized_client' });
      }
      const form = new URLSearchParams(textOf(r));
      issued++;
      return json(200, {
        access_token: `${form.get('subject_token') ?? ''}@${form.get('audience') ?? ''}#${String(issued)}`,
        issued_token_type: 'urn:ietf:params:oauth:token-type:access_token',
        expires_in: 300,
      });
    };
    return fake;
  };
  /** Runs `work` in a call whose verified caller sent `token`. */
  const asCaller = <R>(token: string, work: () => R): R =>
    runInScope('test', () => {
      callScope()?.set(AUTH_TOKEN, token);
      return work();
    });
  const options = {
    tokenUrl: TOKEN_URL,
    clientId: 'orders',
    clientSecret: 'secret',
    audience: 'velo.stock',
  };

  test('[http-t161] exchanges the token of the active call for one of the target audience', async () => {
    const fake = idp();
    const token = oidcTokenExchange({ ...options, actorToken: () => 'orders-machine' });
    assert.equal(await asCaller('user-a', token), 'user-a@velo.stock#1');
    testMatch.same(Object.fromEntries(new URLSearchParams(textOf(fake.sent[0]))), {
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      subject_token: 'user-a',
      subject_token_type: 'urn:ietf:params:oauth:token-type:access_token',
      requested_token_type: 'urn:ietf:params:oauth:token-type:access_token',
      actor_token: 'orders-machine',
      actor_token_type: 'urn:ietf:params:oauth:token-type:access_token',
      audience: 'velo.stock',
    });
    assert.ok(fake.sent[0]?.headers['Authorization']?.startsWith('Basic '));
  });

  test('[http-t162] tokens are kept per caller, never shared between callers, and concurrent calls share one request', async () => {
    const fake = idp();
    const token = oidcTokenExchange(options);
    const [a1, a2] = await Promise.all([asCaller('user-a', token), asCaller('user-a', token)]);
    assert.equal(a1, 'user-a@velo.stock#1');
    assert.equal(a2, a1);
    assert.equal(await asCaller('user-b', token), 'user-b@velo.stock#2');
    assert.equal(await asCaller('user-a', token), 'user-a@velo.stock#1');
    assert.equal(fake.sent.length, 2);
    later(300_000);
    assert.equal(await asCaller('user-a', token), 'user-a@velo.stock#3');
  });

  test('[http-t403] fields keep the tokens of one caller apart, also between concurrent calls', async () => {
    const fake = idp();
    let org = 'acme';
    const token = oidcTokenExchange({ ...options, fields: () => ({ organization: org }) });
    const first = asCaller('user-a', token);
    org = 'velo';
    const second = asCaller('user-a', token);
    assert.notEqual(await first, await second);
    org = 'acme';
    assert.equal(await asCaller('user-a', token), await first);
    testMatch.same(
      fake.sent.map((r) => new URLSearchParams(textOf(r)).get('organization')).sort(),
      ['acme', 'velo'],
    );
  });

  test('[http-t163] a refused exchange fails with OidcTokenRefusedError, never with a token of the service', async () => {
    idp(403);
    const token = oidcTokenExchange(options);
    await assert.rejects(async () => asCaller('user-a', token), OidcTokenRefusedError);
  });

  test('[http-t164] without a caller token it is a developer error; a missing audience fails at once', () => {
    idp();
    const error = testTool.errorOf(() => oidcTokenExchange(options)());
    assert.ok(error instanceof DeveloperError);
    assert.equal(error.code, 'leyyo.http.oidc.no-subject-token');
    const audience = testTool.errorOf(() => oidcTokenExchange({ ...options, audience: '' }));
    assert.equal((audience as DeveloperError).code, 'leyyo.http.oidc.invalid-options');
  });

  test("[http-t165] a given subjectToken is used instead of the call's", async () => {
    idp();
    const token = oidcTokenExchange({ ...options, subjectToken: () => 'user-c' });
    assert.equal(await token(), 'user-c@velo.stock#1');
  });
});

describe('the token request and the calls that wait for it', () => {
  const options = { tokenUrl: 'https://idp/token', clientId: 'orders', clientSecret: 's3cret' };
  const isToken = (r: HttpClientRequest): boolean => r.url.startsWith('https://idp/');
  /** A server whose token endpoint answers after `ms`, and stops when its request is canceled. */
  const slowIdp = (ms: number, timeoutMs?: number): FakeHttpClientProvider => {
    const fake = FakeHttpClientProvider.create()
      .client(timeoutMs === undefined ? {} : { timeoutMs })
      .attach();
    fake.answer = (r) =>
      isToken(r)
        ? new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
              resolve(json(200, { access_token: 't1', expires_in: 300 }));
            }, ms);
            r.signal?.addEventListener('abort', () => {
              clearTimeout(timer);
              reject(new HttpClientCanceledError({ method: r.method, url: r.url }));
            });
          })
        : json(200, { ok: true });
    return fake;
  };

  test('[http-t366] a call that is canceled, or whose deadline passes, never ends the token request others wait for', async () => {
    for (const provide of [
      () => oidcClientCredentials(options),
      () => oidcTokenExchange({ ...options, audience: 'velo.stock', subjectToken: () => 'user' }),
    ]) {
      for (const end of ['cancel', 'deadline'] as const) {
        const fake = slowIdp(120, 1000);
        const client = new HttpClient({ baseUrl: 'https://stock', tokenProvider: provide() });
        const first = asl.$test({}, async () => {
          if (end === 'cancel') {
            const caller = new AbortController();
            callSignal.set(caller.signal);
            setTimeout(() => {
              caller.abort();
            }, 20);
          } else {
            callDeadline.set(30);
          }
          return client.get('/items');
        });
        const others = Array.from({ length: 5 }, () => asl.$test({}, () => client.get('/items')));
        const at = performance.now();
        await assert.rejects(
          first,
          end === 'cancel' ? HttpClientCanceledError : HttpClientTimeoutError,
        );
        // The one that ended does not wait for the token either.
        assert.ok(performance.now() - at < 110);
        const answers = await Promise.all(others);
        testMatch.same(
          answers.map((r) => r.status),
          [200, 200, 200, 200, 200],
        );
        assert.equal(fake.sent.filter(isToken).length, 1);
        provider.$testClear('http-client');
      }
    }
  });

  test('[http-t367] timeoutMs of the token provider, 10 s when nothing gives one', async () => {
    const fake = slowIdp(0);
    const sentWith = async (timeoutMs?: number): Promise<number | undefined> => {
      const client = new HttpClient({
        baseUrl: 'https://stock',
        timeoutMs: 5000,
        tokenProvider: oidcClientCredentials({
          ...options,
          ...(timeoutMs === undefined ? {} : { timeoutMs }),
        }),
      });
      await client.get('/items');
      return fake.sent.filter(isToken).at(-1)?.timeoutMs;
    };
    assert.equal(await sentWith(), 10_000);
    assert.equal(await sentWith(700), 700);
    // The default of the area still counts before the 10 s.
    provider.$testClear('http-client');
    const area = slowIdp(0, 2500);
    const client = new HttpClient({
      baseUrl: 'https://stock',
      tokenProvider: oidcClientCredentials(options),
    });
    await client.get('/items');
    assert.equal(area.sent.find(isToken)?.timeoutMs, 2500);
    assert.equal(config.isLoaded, false);
    for (const wrong of [0, -5, 1.5, 3_000_000_000]) {
      assert.equal(
        testTool.codeOf(() => oidcClientCredentials({ ...options, timeoutMs: wrong })),
        'leyyo.http.oidc.invalid-options',
      );
    }
  });

  test('[http-t368] the time limit of a request holds while its token is asked for', async () => {
    const fake = slowIdp(400, 5000);
    const client = new HttpClient({
      baseUrl: 'https://stock',
      tokenProvider: oidcClientCredentials(options),
    });
    const at = performance.now();
    await assert.rejects(client.get('/items', { timeoutMs: 50 }), HttpClientTimeoutError);
    assert.ok(performance.now() - at < 300);
    assert.equal(fake.sent.filter((r) => !isToken(r)).length, 0);
    // The token request went on: the next call has its token.
    assert.equal((await client.get('/items')).status, 200);
    assert.equal(fake.sent.filter(isToken).length, 1);
  });
});

describe('a token due for renewal that is still valid', () => {
  const options = { tokenUrl: 'https://idp/token', clientId: 'orders', clientSecret: 's3cret' };
  const isToken = (r: HttpClientRequest): boolean => r.url === options.tokenUrl;
  const asked = (fake: FakeHttpClientProvider): number => fake.sent.filter(isToken).length;
  /** A token endpoint whose nth answer is `answers[n]`, the last one from then on. */
  const idp = (
    ...answers: readonly (() => HttpClientReply | Promise<HttpClientReply>)[]
  ): FakeHttpClientProvider => {
    const fake = server();
    let count = 0;
    fake.answer = async (r) => {
      if (!isToken(r)) {
        return json(200, { ok: true });
      }
      count += 1;
      return answers[Math.min(count, answers.length) - 1]?.() ?? json(500);
    };
    return fake;
  };
  /** A token for five minutes, due for renewal after four. */
  const give = (value: string) => (): HttpClientReply =>
    json(200, { access_token: value, expires_in: 300 });
  const down = (): HttpClientReply => json(503);
  /** Collects the warnings in place of the log. */
  const quiet = (): unknown[][] => {
    const warnings: unknown[][] = [];
    const proto = Logger.prototype as unknown as { readonly warn: unknown };
    vi.spyOn(proto, 'warn', 'get').mockReturnValue((...args: unknown[]) => {
      warnings.push(args);
    });
    return warnings;
  };

  test('[http-t372] a failed early renewal keeps the valid token, warns, asks again after 30 s; past its end the call fails', async () => {
    const warned = quiet();
    const fake = idp(give('t1'), down);
    const token = oidcClientCredentials(options);
    assert.equal(await token(), 't1');
    later(241_000);
    assert.equal(await token(), 't1');
    assert.equal(await token(), 't1');
    assert.equal(asked(fake), 2);
    assert.equal(warned.length, 1);
    later(30_000);
    assert.equal(await token(), 't1');
    assert.equal(asked(fake), 3);
    later(30_000);
    await assert.rejects(async () => token(), ServiceUnavailableError);
  });

  test('[http-t373] a slow early renewal holds a call for a part of its own time limit only, and its token is used once it comes', async () => {
    quiet();
    const fake = idp(give('t1'), () => testTool.settle(300).then(give('t2')));
    const client = new HttpClient({
      baseUrl: 'https://stock',
      tokenProvider: oidcClientCredentials(options),
    });
    await client.get('/items');
    later(241_000);
    await client.get('/items', { timeoutMs: 200 });
    assert.equal(fake.sent.at(-1)?.headers['Authorization'], 'Bearer t1');
    await testTool.settle(350);
    await client.get('/items');
    assert.equal(fake.sent.at(-1)?.headers['Authorization'], 'Bearer t2');
    assert.equal(asked(fake), 2);
  });

  test('[http-t374] a token the called service refused with 401 is never sent again, also when no new one can be had', async () => {
    quiet();
    const fake = idp(give('t1'), down, give('t2'));
    const grant = fake.answer;
    fake.answer = (r) => (r.headers['Authorization'] === 'Bearer t1' ? json(401) : grant(r));
    const read = oidcClientCredentials(options);
    // A driver may wrap the provider; the refusal reaches the token all the same.
    const client = new HttpClient({ baseUrl: 'https://stock', tokenProvider: () => read() });
    await assert.rejects(client.get('/items'), UnauthorizedError);
    await assert.rejects(client.get('/items'), ServiceUnavailableError);
    assert.equal((await client.get('/items')).status, 200);
    await client.get('/items');
    assert.equal(asked(fake), 3);
    // Also a stream, and only a token that was sent.
    fake.answer = (r) => (isToken(r) ? give('t3')() : json(401));
    await assert.rejects(client.get('/items', { shouldSendToken: false }), UnauthorizedError);
    assert.equal(await read(), 't2');
    await assert.rejects(client.stream('GET', '/items'), UnauthorizedError);
    assert.equal(await read(), 't3');
  });

  test('[http-t377] a provider that can be told gets the time of the call and the token a service refused', async () => {
    quiet();
    const told: unknown[] = [];
    const own = Object.assign(
      (call?: unknown) => {
        told.push(call);
        return 'c1';
      },
      { refuse: (token: string) => void told.push(token) },
    );
    const fake = idp(give('t1'), give('t2'));
    const grant = fake.answer;
    fake.answer = (r) => (isToken(r) ? grant(r) : json(401));
    const client = new HttpClient({ baseUrl: 'https://stock', tokenProvider: own });
    await assert.rejects(client.get('/items', { timeoutMs: 800 }), UnauthorizedError);
    assert.deepEqual(told, [{ timeoutMs: 800 }, 'c1']);
    // Another function gets nothing: its parameters are its own.
    const plain = new HttpClient({
      baseUrl: 'https://stock',
      tokenProvider: (...args: unknown[]) => `n${String(args.length)}`,
    });
    await assert.rejects(plain.get('/items'), UnauthorizedError);
    assert.equal(fake.sent.at(-1)?.headers['Authorization'], 'Bearer n0');
    // The providers of this package can be told by other clients (gRPC).
    const token = oidcClientCredentials(options);
    assert.equal(await token({ timeoutMs: 500 }), 't1');
    token.refuse('t1');
    assert.equal(await token(), 't2');
  });

  test('[http-t378] a token the server grants again after a 401 is kept: one more request, not one per call', async () => {
    quiet();
    const fake = idp(give('t1'), give('t1'), give('t1'), give('t1'));
    const token = oidcClientCredentials(options);
    assert.equal(await token(), 't1');
    token.refuse('t1');
    assert.equal(await token(), 't1');
    assert.equal(await token(), 't1');
    assert.equal(await token(), 't1');
    assert.equal(asked(fake), 2);
  });

  test('[http-t375] an exchanged token is kept too when its early renewal fails', async () => {
    quiet();
    const fake = idp(give('x1'), down);
    const token = oidcTokenExchange({
      ...options,
      audience: 'velo.stock',
      subjectToken: () => 'user-a',
    });
    assert.equal(await token(), 'x1');
    later(241_000);
    assert.equal(await token(), 'x1');
    assert.equal(await token(), 'x1');
    assert.equal(asked(fake), 2);
    later(60_000);
    await assert.rejects(async () => token(), ServiceUnavailableError);
  });

  test("[http-t376] a refused exchange ends the use of the kept token: the caller's own is no longer good", async () => {
    quiet();
    const refused = (): HttpClientReply => json(400, { error: 'invalid_grant' });
    const tooMany = (): HttpClientReply => json(429);
    idp(give('x1'), tooMany, refused);
    const token = oidcTokenExchange({
      ...options,
      audience: 'velo.stock',
      subjectToken: () => 'user-a',
    });
    assert.equal(await token(), 'x1');
    later(241_000);
    // Too many requests say nothing about the caller.
    assert.equal(await token(), 'x1');
    later(30_000);
    await assert.rejects(async () => token(), OidcTokenRefusedError);
    await assert.rejects(async () => token(), OidcTokenRefusedError);
  });
});
