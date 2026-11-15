import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  asl,
  BaseError,
  ConflictError,
  provider,
  resolveType,
  ServiceUnavailableError,
  systemInfo,
  UnauthorizedError,
} from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import * as http from '@leyyo/http';
import {
  HttpClient,
  httpHookTransport,
  OidcAnswerError,
  oidcClientCredentials,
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

describe('[4.1] httpHookTransport', () => {
  it('[4.1.1] send posts the data to {path}/{channel}', async () => {
    const fake = server();
    const transport = httpHookTransport(new HttpClient({ baseUrl: 'http://registry' }));
    await transport.send('sql.opened', { name: 'main' });
    await httpHookTransport(new HttpClient({ baseUrl: 'http://registry/api' }), {
      path: '/own/hooks/',
    }).send('scheduler.run-finished', { id: 1 });
    expect(fake.sent[0]?.method).toBe('POST');
    expect(fake.sent[0]?.url).toBe('http://registry/leyyo/hooks/sql.opened');
    expect(JSON.parse(textOf(fake.sent[0]))).toEqual({ name: 'main' });
    expect(fake.sent[1]?.url).toBe('http://registry/api/own/hooks/scheduler.run-finished');
  });

  it('[4.1.2] request posts to {path}/{channel}/request and gives back the answer body', async () => {
    const fake = server();
    fake.answer = (r) => json(200, { echo: JSON.parse(textOf(r)) as unknown });
    const transport = httpHookTransport(new HttpClient({ baseUrl: 'http://registry' }));
    const answer = await transport.request<{ echo: unknown }>('scheduler.state', { job: 'a' });
    expect(fake.sent[0]?.method).toBe('POST');
    expect(fake.sent[0]?.url).toBe('http://registry/leyyo/hooks/scheduler.state/request');
    expect(answer).toEqual({ echo: { job: 'a' } });
  });

  it("[4.1.3] failures are the client's own errors", async () => {
    const fake = server();
    fake.answer = () => json(401, { error: 'no' });
    const transport = httpHookTransport(new HttpClient({ baseUrl: 'http://registry' }));
    await expect(transport.send('sql.opened', {})).rejects.toBeInstanceOf(UnauthorizedError);
    await expect(transport.request('sql.state')).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it('[4.1.4] consume polls with the cursor, calls the handler per item in order, and stops', async () => {
    const fake = server();
    const pages: HookPollResponse[] = [
      { items: [{ n: 1 }, { n: 2 }], cursor: 'c2' },
      { items: [] },
      { items: [{ n: 3 }], cursor: 'c3' },
    ];
    fake.answer = () => json(200, pages.shift() ?? { items: [] });
    const transport = httpHookTransport(new HttpClient({ baseUrl: 'http://registry' }), {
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
    await testTool.settle(80);
    await stop();
    const count = fake.sent.length;
    await testTool.settle(40);
    expect(seen).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
    expect(fake.sent.length).toBe(count);
    expect(fake.sent[0]?.method).toBe('GET');
    const base = 'http://registry/leyyo/hooks/scheduler.pause-job?mode=broadcast&group=billing';
    expect(fake.sent[0]?.url).toBe(`${base}&instance=pod-1`);
    expect(fake.sent[1]?.url).toBe(`${base}&instance=pod-1&after=c2`);
    expect(fake.sent[2]?.url).toBe(`${base}&instance=pod-1&after=c2`);
    expect(fake.sent[3]?.url).toBe(`${base}&instance=pod-1&after=c3`);
  });

  it('[4.1.5] a failed poll or handler is logged and polling goes on', async () => {
    const fake = server();
    let calls = 0;
    fake.answer = () => {
      calls++;
      return calls === 1 ? json(503, undefined) : json(200, { items: ['a', 'b'], cursor: 'x' });
    };
    const transport = httpHookTransport(new HttpClient({ baseUrl: 'http://registry' }), {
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
    await testTool.settle(50);
    await stop();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((d) => d === 'b')).toBe(true);
    const base = 'http://registry/leyyo/hooks/scheduler.trigger-job?mode=broadcast&group=billing';
    expect(fake.sent[1]?.url).toBe(`${base}&instance=pod-1`);
    expect(fake.sent[2]?.url).toBe(`${base}&instance=pod-1&after=x`);
  });

  it('[4.1.6] channels and options are checked', async () => {
    const client = new HttpClient({ baseUrl: 'http://registry' });
    expect(testTool.codeOf(() => httpHookTransport(client, { path: 'leyyo/hooks?x' }))).toBe(
      'leyyo.http.hook.invalid-options',
    );
    expect(testTool.codeOf(() => httpHookTransport(client, { pollMs: 0 }))).toBe(
      'leyyo.http.hook.invalid-options',
    );
    const transport = httpHookTransport(client);
    await expect(transport.send('../admin', {})).rejects.toMatchObject({
      code: 'leyyo.http.hook.invalid-channel',
    });
    await expect(transport.send('Sql.Opened', {})).rejects.toMatchObject({
      code: 'leyyo.http.hook.invalid-channel',
    });
  });

  it('[4.1.7] a client without the correlation id sends nothing of the context', async () => {
    const fake = server();
    const transport = httpHookTransport(
      new HttpClient({ baseUrl: 'http://registry', shouldSendCorrelationId: false }),
    );
    await asl.$test({ correlationId: 'work-1' }, async () => {
      await transport.send('sql.opened', {});
    });
    expect(Object.values(fake.sent[0]?.headers ?? {})).not.toContain('work-1');
    expect(fake.sent[0]?.headers['baggage']).toBeUndefined();
  });

  it('[4.1.8] a shared poll sends mode, group and instance, and never a cursor', async () => {
    const fake = server();
    let calls = 0;
    fake.answer = () => {
      calls++;
      return json(200, calls === 1 ? { items: ['a'], cursor: 'c1' } : { items: [] });
    };
    const transport = httpHookTransport(new HttpClient({ baseUrl: 'http://registry' }), {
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
      'http://registry/leyyo/hooks/scheduler.trigger-job' +
      '?mode=shared&group=billing-service&instance=billing-service-7d9f-x2k';
    expect(seen).toEqual(['a']);
    expect(fake.sent.length).toBeGreaterThan(1);
    for (const request of fake.sent) {
      expect(request.method).toBe('GET');
      expect(request.url).toBe(shared);
    }
  });

  it('[4.1.9] a broadcast poll keeps its own cursor; the instance is the host name by default', async () => {
    const fake = server();
    fake.answer = () => json(200, { items: [], cursor: 'c9' });
    const transport = httpHookTransport(new HttpClient({ baseUrl: 'http://registry' }), {
      pollMs: 10,
      group: 'billing-service',
    });
    const stop = await transport.consume('scheduler.cancel-run', () => Promise.resolve(), {
      mode: 'broadcast',
    });
    await testTool.settle(30);
    await stop();
    const instance = systemInfo.hostname.toLowerCase().replace(/[^a-z0-9-]/g, '-');
    const base =
      'http://registry/leyyo/hooks/scheduler.cancel-run?mode=broadcast&group=billing-service' +
      `&instance=${encodeURIComponent(instance)}`;
    expect(fake.sent[0]?.url).toBe(base);
    expect(fake.sent[1]?.url).toBe(`${base}&after=c9`);
  });

  it('[4.1.10] group, instance and mode are checked', async () => {
    const client = new HttpClient({ baseUrl: 'http://registry' });
    expect(testTool.codeOf(() => httpHookTransport(client, { group: 'Billing' }))).toBe(
      'leyyo.http.hook.invalid-options',
    );
    expect(testTool.codeOf(() => httpHookTransport(client, { instance: 'pod_1' }))).toBe(
      'leyyo.http.hook.invalid-options',
    );
    const transport = httpHookTransport(client, { group: 'billing' });
    await expect(
      transport.consume('sql.opened', () => Promise.resolve(), {
        mode: 'all' as unknown as 'shared',
      }),
    ).rejects.toMatchObject({ code: 'leyyo.http.hook.invalid-options' });
  });

  it('[4.1.11] a refusal of the other side rejects the request with the revived class', async () => {
    const fake = server();
    fake.answer = () =>
      json(409, {
        name: 'ConflictError',
        message: 'the job is running',
        params: { job: 'nightly' },
      });
    const transport = httpHookTransport(new HttpClient({ baseUrl: 'http://registry' }));
    const failed = await testTool.rejectionOf(
      transport.request('scheduler.trigger-job', { job: 'nightly' }),
    );
    expect(failed).toBeInstanceOf(ConflictError);
    expect((failed as ConflictError).message).toBe('the job is running');
    expect((failed as ConflictError).params).toMatchObject({ job: 'nightly' });
  });
});

describe('[4.2] oidcClientCredentials', () => {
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

  it('[4.2.1] discovers the token endpoint once and posts the grant with Basic auth', async () => {
    const fake = idp();
    const token = oidcClientCredentials({
      issuer: `${ISSUER}/`,
      clientId: 'svc:a',
      clientSecret: 's e/c',
      scope: 'hooks.write hooks.read',
      audience: 'registry',
    });
    expect(await token()).toBe('t1');
    const request = tokenCalls(fake)[0];
    expect(fake.sent[0]?.url).toBe(`${ISSUER}/.well-known/openid-configuration`);
    expect(request?.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    expect(Object.fromEntries(new URLSearchParams(textOf(request)))).toEqual({
      grant_type: 'client_credentials',
      scope: 'hooks.write hooks.read',
      audience: 'registry',
    });
    expect(request?.headers['Authorization']).toBe(
      `Basic ${Buffer.from('svc%3Aa:s+e%2Fc').toString('base64')}`,
    );
  });

  it('[4.2.2] the token is cached, and renewed earlyRefreshMs before it expires', async () => {
    const fake = idp(60);
    const token = oidcClientCredentials({
      tokenUrl: TOKEN_URL,
      clientId: 'svc',
      clientSecret: 'secret',
      earlyRefreshMs: 20_000,
    });
    expect(await token()).toBe('t1');
    expect(await token()).toBe('t1');
    expect(tokenCalls(fake)).toHaveLength(1);
    later(39_000);
    expect(await token()).toBe('t1');
    later(1_001);
    expect(await token()).toBe('t2');
    expect(tokenCalls(fake)).toHaveLength(2);
    expect(fake.sent.some((r) => r.url.includes('.well-known'))).toBe(false);
  });

  it('[4.2.3] concurrent callers share one request', async () => {
    const fake = idp();
    const token = oidcClientCredentials({ issuer: ISSUER, clientId: 'svc', clientSecret: 'x' });
    const tokens = await Promise.all([token(), token(), token()]);
    expect(tokens).toEqual(['t1', 't1', 't1']);
    expect(tokenCalls(fake)).toHaveLength(1);
    expect(fake.sent.filter((r) => r.url.includes('.well-known'))).toHaveLength(1);
  });

  it('[4.2.4] a refusal is OidcTokenRefusedError, and the next call tries again', async () => {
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
    expect(failed).toBeInstanceOf(OidcTokenRefusedError);
    expect((failed as OidcTokenRefusedError).params).toMatchObject({
      tokenUrl: TOKEN_URL,
      clientId: 'svc',
      status: 401,
    });
    expect(await token()).toBe('ok');
  });

  it('[4.2.5] an answer without token_endpoint or access_token is OidcAnswerError', async () => {
    const fake = server();
    fake.answer = (r) => (r.method === 'GET' ? json(200, { issuer: ISSUER }) : json(200, {}));
    await expect(
      Promise.resolve(
        oidcClientCredentials({ issuer: ISSUER, clientId: 'a', clientSecret: 'b' })(),
      ),
    ).rejects.toMatchObject({ name: 'OidcAnswerError', params: { field: 'token_endpoint' } });
    await expect(
      Promise.resolve(
        oidcClientCredentials({ tokenUrl: TOKEN_URL, clientId: 'a', clientSecret: 'b' })(),
      ),
    ).rejects.toBeInstanceOf(OidcAnswerError);
  });

  it('[4.2.6] options are checked', () => {
    expect(testTool.codeOf(() => oidcClientCredentials({ clientId: 'a', clientSecret: 'b' }))).toBe(
      'leyyo.http.oidc.invalid-options',
    );
    expect(
      testTool.codeOf(() =>
        oidcClientCredentials({ issuer: 'idp', clientId: 'a', clientSecret: 'b' }),
      ),
    ).toBe('leyyo.http.oidc.invalid-options');
    expect(
      testTool.codeOf(() =>
        oidcClientCredentials({
          tokenUrl: TOKEN_URL,
          clientId: 'a',
          clientSecret: 'b',
          earlyRefreshMs: -1,
        }),
      ),
    ).toBe('leyyo.http.oidc.invalid-options');
  });

  it('[4.2.7] it plugs into tokenProvider; the token requests carry nothing of the context', async () => {
    const fake = idp();
    fake.answer = ((inner) => (r: HttpClientRequest) =>
      r.url.startsWith('http://registry') ? json(204, undefined) : inner(r))(fake.answer);
    const client = new HttpClient({
      baseUrl: 'http://registry',
      shouldSendCorrelationId: false,
      tokenProvider: oidcClientCredentials({ issuer: ISSUER, clientId: 'a', clientSecret: 'b' }),
    });
    await asl.$test({ correlationId: 'work-2' }, async () => {
      await httpHookTransport(client).send('sql.opened', {});
    });
    const hook = fake.sent.find((r) => r.url.startsWith('http://registry'));
    expect(hook?.headers['Authorization']).toBe('Bearer t1');
    for (const request of fake.sent) {
      expect(Object.values(request.headers)).not.toContain('work-2');
    }
  });

  it('[4.2.8] a token endpoint that cannot be reached or does not answer is no refusal', async () => {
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
    expect(down).toBeInstanceOf(http.HttpClientNetworkError);
    expect(down).not.toBeInstanceOf(OidcTokenRefusedError);
    fake.answer = (r) => {
      throw new http.HttpClientTimeoutError({ method: r.method, url: r.url, timeoutMs: 1000 });
    };
    const late: unknown = await testTool.rejectionOf(() => token());
    expect(late).toBeInstanceOf(http.HttpClientTimeoutError);
    expect(late).not.toBeInstanceOf(OidcTokenRefusedError);
  });

  it('[4.2.9] a refusal or an answer without a token is not tried again by retry', async () => {
    const fake = server();
    let answer: HttpClientReply = json(401, { error: 'invalid_client' });
    fake.answer = (r) => (r.url.startsWith('http://registry') ? json(204, undefined) : answer);
    const client = new HttpClient({
      baseUrl: 'http://registry',
      retry: { times: 3, delayMs: 1 },
      tokenProvider: oidcClientCredentials({
        tokenUrl: TOKEN_URL,
        clientId: 'a',
        clientSecret: 'b',
      }),
    });
    await expect(client.get('/x')).rejects.toBeInstanceOf(OidcTokenRefusedError);
    expect(tokenCalls(fake)).toHaveLength(1);
    answer = json(200, {});
    await expect(client.get('/x')).rejects.toBeInstanceOf(OidcAnswerError);
    expect(tokenCalls(fake)).toHaveLength(2);
    expect(fake.sent.some((r) => r.url.startsWith('http://registry'))).toBe(false);
  });

  it('[4.2.10] a 5xx of the token endpoint keeps its class and is tried again; a 4xx is not', async () => {
    const fake = server();
    const answers = [json(503, undefined), json(502, undefined)];
    fake.answer = (r) => {
      if (r.url.startsWith('http://registry')) {
        return json(204, undefined);
      }
      return answers.shift() ?? json(200, { access_token: 'ok', expires_in: 60 });
    };
    const client = new HttpClient({
      baseUrl: 'http://registry',
      retry: { times: 3, delayMs: 1 },
      tokenProvider: oidcClientCredentials({
        tokenUrl: TOKEN_URL,
        clientId: 'a',
        clientSecret: 'b',
      }),
    });
    expect((await client.get('/x')).status).toBe(204);
    expect(tokenCalls(fake)).toHaveLength(3);
    const alone = oidcClientCredentials({ tokenUrl: TOKEN_URL, clientId: 'a', clientSecret: 'b' });
    answers.push(json(503, undefined));
    const down: unknown = await testTool.rejectionOf(() => alone());
    expect(down).toBeInstanceOf(ServiceUnavailableError);
    expect(down).not.toBeInstanceOf(OidcTokenRefusedError);
    for (const status of [400, 403]) {
      answers.push(json(status, { error: 'invalid_client' }));
      const refused: unknown = await testTool.rejectionOf(() => alone());
      expect(refused).toBeInstanceOf(OidcTokenRefusedError);
      expect((refused as OidcTokenRefusedError).params['status']).toBe(status);
    }
  });

  it('[4.2.11] a discovery document is trusted only with its issuer and a token endpoint on its origin', async () => {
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
      expect(failed).toBeInstanceOf(OidcUntrustedDiscoveryError);
      expect((failed as OidcUntrustedDiscoveryError).params).toMatchObject({ field });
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
    expect(fake.sent.filter((r) => r.method === 'POST')).toHaveLength(0);
    document = { issuer: `${ISSUER}/`, token_endpoint: 'https://tokens.example/token' };
    await untrusted('token_endpoint');
    expect(await ask(['https://tokens.example'])).toBe('ok');
    document = { issuer: ISSUER, token_endpoint: TOKEN_URL };
    expect(await ask()).toBe('ok');
    expect(
      testTool.codeOf(() =>
        oidcClientCredentials({
          issuer: ISSUER,
          clientId: 'a',
          clientSecret: 'b',
          tokenOrigins: ['https://tokens.example/path'],
        }),
      ),
    ).toBe('leyyo.http.oidc.invalid-options');
  });

  it('[4.2.12] an http issuer or token URL is refused outside a local run; loopback is taken', async () => {
    const fake = server();
    fake.answer = () => json(200, { access_token: 'ok', expires_in: 60 });
    const insecure = oidcClientCredentials({
      tokenUrl: 'http://idp.example/token',
      clientId: 'a',
      clientSecret: 'b',
    });
    const failed = await testTool.rejectionOf(() => Promise.resolve(insecure()));
    expect(failed).toMatchObject({ code: 'leyyo.http.oidc.insecure-url' });
    const fromIssuer = oidcClientCredentials({
      issuer: 'http://idp.example',
      clientId: 'a',
      clientSecret: 'b',
    });
    expect(await testTool.rejectionOf(() => Promise.resolve(fromIssuer()))).toMatchObject({
      code: 'leyyo.http.oidc.insecure-url',
    });
    expect(fake.sent).toHaveLength(0);
    const local = oidcClientCredentials({
      tokenUrl: 'http://127.0.0.1:8080/token',
      clientId: 'a',
      clientSecret: 'b',
    });
    expect(await local()).toBe('ok');
  });

  it('[4.2.13] expires_in is taken between 30 seconds and 24 hours; early refresh at most half of it', async () => {
    const fake = server();
    let expiresIn: unknown = -5;
    fake.answer = () =>
      json(200, { access_token: `t${String(fake.sent.length)}`, expires_in: expiresIn });
    const token = oidcClientCredentials({ tokenUrl: TOKEN_URL, clientId: 'a', clientSecret: 'b' });
    // A negative lifetime is 30 seconds, renewed after 15: no storm of requests.
    expect(await token()).toBe('t1');
    expect(await token()).toBe('t1');
    later(14_000);
    expect(await token()).toBe('t1');
    later(15_001);
    expect(await token()).toBe('t2');
    vi.restoreAllMocks();
    // A lifetime of 100 years is 24 hours.
    expiresIn = 100 * 365 * 24 * 3600;
    const long = oidcClientCredentials({ tokenUrl: TOKEN_URL, clientId: 'a', clientSecret: 'b' });
    expect(await long()).toBe('t3');
    later(24 * 3600 * 1000 - 60_001);
    expect(await long()).toBe('t3');
    later(24 * 3600 * 1000 - 59_000);
    expect(await long()).toBe('t4');
  });
});

describe('[4.3] texts', () => {
  it('[4.3.1] every exported error class has its en text', () => {
    const texts = JSON.parse(
      readFileSync(new URL('../src/assets/i18n/en.json', import.meta.url), 'utf8'),
    ) as Record<string, Record<string, string>>;
    const names = Object.entries(http)
      .filter(([, value]) => typeof value === 'function' && value.prototype instanceof BaseError)
      .map(([name]) => name);
    expect(names).toContain('OidcTokenRefusedError');
    for (const name of names) {
      expect(texts['leyyo.http.error']?.[name], name).toBeTypeOf('string');
    }
  });

  it('[4.3.2] every value of every literal is registered under its FQN and has its en text', () => {
    const texts = JSON.parse(
      readFileSync(new URL('../src/assets/i18n/en.json', import.meta.url), 'utf8'),
    ) as Record<string, Record<string, string>>;
    const literals: [string, readonly string[]][] = [
      ['leyyo.http.HttpMethod', http.HttpMethodItems],
      ['leyyo.http.DurationKind', http.DurationKindItems],
    ];
    for (const [fqn, items] of literals) {
      expect(resolveType(fqn).name, fqn).toBe(fqn);
      expect(Object.keys(texts[fqn] ?? {}).sort(), fqn).toEqual([...items].sort());
    }
  });
});
