import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  asl,
  BaseError,
  ConflictError,
  DeveloperError,
  provider,
  systemInfo,
  UnauthorizedError,
  type ProviderFactory,
} from '@leyyo/core';
import * as http from '@leyyo/http';
import {
  HttpClient,
  HttpClientProvider,
  HttpClientSetup,
  httpHookTransport,
  OidcAnswerError,
  oidcClientCredentials,
  OidcTokenRefusedError,
  type HookPollResponse,
  type HttpClientReply,
  type HttpClientRequest,
  type HttpClientSetupOptions,
} from '@leyyo/http';

/** A server in process: routes each request to the test's handler and keeps the requests. */
class FakeServer extends HttpClientProvider<undefined> {
  readonly native = undefined;
  readonly sent: HttpClientRequest[] = [];
  route: (request: HttpClientRequest) => Promise<HttpClientReply> | HttpClientReply = () =>
    json(204, undefined);

  static create(): HttpClientSetup<FakeServer> {
    const factory: ProviderFactory<FakeServer, HttpClientSetupOptions> = (o, n) =>
      new FakeServer(n, o);
    return new HttpClientSetup(undefined, factory);
  }

  protected constructor(name: string | undefined, options: Readonly<HttpClientSetupOptions>) {
    super('fake', name, options.client);
  }

  async send(request: HttpClientRequest): Promise<HttpClientReply> {
    this.sent.push(request);
    if (request.signal?.aborted === true) {
      throw new http.HttpClientCanceledError({ method: request.method, url: request.url });
    }
    return this.route(request);
  }
}

const json = (status: number, body: unknown): HttpClientReply => ({
  status,
  headers: body === undefined ? {} : { 'content-type': 'application/json' },
  body: body === undefined ? new Uint8Array() : new TextEncoder().encode(JSON.stringify(body)),
});

const textOf = (request: HttpClientRequest | undefined): string =>
  new TextDecoder().decode((request?.body as Uint8Array | undefined) ?? new Uint8Array());

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const codeOf = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (e) {
    return e instanceof DeveloperError ? e.code : undefined;
  }
  return undefined;
};

const server = (): FakeServer => FakeServer.create().client({ timeoutMs: 1000 }).attach();

afterEach(() => {
  provider.$testClear('http-client');
});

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
    fake.route = (r) => json(200, { echo: JSON.parse(textOf(r)) as unknown });
    const transport = httpHookTransport(new HttpClient({ baseUrl: 'http://registry' }));
    const answer = await transport.request<{ echo: unknown }>('scheduler.state', { job: 'a' });
    expect(fake.sent[0]?.method).toBe('POST');
    expect(fake.sent[0]?.url).toBe('http://registry/leyyo/hooks/scheduler.state/request');
    expect(answer).toEqual({ echo: { job: 'a' } });
  });

  it("[4.1.3] failures are the client's own errors", async () => {
    const fake = server();
    fake.route = () => json(401, { error: 'no' });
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
    fake.route = () => json(200, pages.shift() ?? { items: [] });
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
    await wait(80);
    await stop();
    const count = fake.sent.length;
    await wait(40);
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
    fake.route = () => {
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
    await wait(50);
    await stop();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((d) => d === 'b')).toBe(true);
    const base = 'http://registry/leyyo/hooks/scheduler.trigger-job?mode=broadcast&group=billing';
    expect(fake.sent[1]?.url).toBe(`${base}&instance=pod-1`);
    expect(fake.sent[2]?.url).toBe(`${base}&instance=pod-1&after=x`);
  });

  it('[4.1.6] channels and options are checked', async () => {
    const client = new HttpClient({ baseUrl: 'http://registry' });
    expect(codeOf(() => httpHookTransport(client, { path: 'leyyo/hooks?x' }))).toBe(
      'leyyo.http.hook.invalid-options',
    );
    expect(codeOf(() => httpHookTransport(client, { pollMs: 0 }))).toBe(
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
    fake.route = () => {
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
    await wait(50);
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
    fake.route = () => json(200, { items: [], cursor: 'c9' });
    const transport = httpHookTransport(new HttpClient({ baseUrl: 'http://registry' }), {
      pollMs: 10,
      group: 'billing-service',
    });
    const stop = await transport.consume('scheduler.cancel-run', () => Promise.resolve(), {
      mode: 'broadcast',
    });
    await wait(30);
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
    expect(codeOf(() => httpHookTransport(client, { group: 'Billing' }))).toBe(
      'leyyo.http.hook.invalid-options',
    );
    expect(codeOf(() => httpHookTransport(client, { instance: 'pod_1' }))).toBe(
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
    fake.route = () =>
      json(409, {
        name: 'ConflictError',
        message: 'the job is running',
        params: { job: 'nightly' },
      });
    const transport = httpHookTransport(new HttpClient({ baseUrl: 'http://registry' }));
    const failed = await transport.request('scheduler.trigger-job', { job: 'nightly' }).then(
      () => undefined,
      (e: unknown) => e,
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
  const idp = (expiresIn = 3600): FakeServer => {
    const fake = server();
    let issued = 0;
    fake.route = async (r) => {
      if (r.url === `${ISSUER}/.well-known/openid-configuration`) {
        return json(200, { issuer: ISSUER, token_endpoint: TOKEN_URL });
      }
      if (r.url === TOKEN_URL && r.method === 'POST') {
        await wait(5);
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
  const tokenCalls = (fake: FakeServer): HttpClientRequest[] =>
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
    const fake = idp(1);
    const token = oidcClientCredentials({
      tokenUrl: TOKEN_URL,
      clientId: 'svc',
      clientSecret: 'secret',
      earlyRefreshMs: 900,
    });
    expect(await token()).toBe('t1');
    expect(await token()).toBe('t1');
    expect(tokenCalls(fake)).toHaveLength(1);
    await wait(150);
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
    fake.route = () => {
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
    const failed = await Promise.resolve(token()).catch((e: unknown) => e);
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
    fake.route = (r) => (r.method === 'GET' ? json(200, { issuer: ISSUER }) : json(200, {}));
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
    expect(codeOf(() => oidcClientCredentials({ clientId: 'a', clientSecret: 'b' }))).toBe(
      'leyyo.http.oidc.invalid-options',
    );
    expect(
      codeOf(() => oidcClientCredentials({ issuer: 'idp', clientId: 'a', clientSecret: 'b' })),
    ).toBe('leyyo.http.oidc.invalid-options');
    expect(
      codeOf(() =>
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
    fake.route = ((inner) => (r: HttpClientRequest) =>
      r.url.startsWith('http://registry') ? json(204, undefined) : inner(r))(fake.route);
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
});
