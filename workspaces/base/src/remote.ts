import {
  BadGatewayError,
  builtin,
  defineHost,
  DeveloperError,
  GatewayTimeoutError,
  parseInput,
  registry,
  reviveError,
  ServiceUnavailableError,
  stereotypes,
  ValidationError,
  type AnyClass,
  type DecoratorDef,
  type PublicError,
  type UniversalDecorator,
} from '@leyyo/core';
import { mediaVersion, routesOf, sourcesOf, type HttpRoute } from '@leyyo/common-http';
import {
  HttpClient,
  type HttpClientConfig,
  type HttpRequestOptions,
  type QueryValue,
} from './client.ts';
import { HttpClientBodyError, HttpClientNetworkError, HttpClientTimeoutError } from './errors.ts';
import { checkOptions, type DurationThreshold } from './provider.ts';
import { remoteEndpoints } from './remote-endpoints.ts';
import { eventStreamReader } from './event-stream-reader.ts';

/** Tries of an event stream to connect again in a row, without `@Retry`. */
const EVENT_STREAM_RETRIES = 5;
/** The wait before an event stream connects again, until the server sends its `retry:`. */
const EVENT_STREAM_RETRY_MS = 1000;

/** Options of `@Remote`: those of `HttpClient`, with a `baseUrl` that may be read late. */
export interface RemoteOptions extends Omit<HttpClientConfig, 'baseUrl'> {
  /**
   * The address of the target service. A function is read on the first call, after the config
   * is loaded: `() => config.get(OrdersConfig).baseUrl`.
   */
  readonly baseUrl: string | (() => string);
  /**
   * The name of the service it calls (`order-service`), reported on the hub as the `remote` of its
   * call endpoints; the first segment of the path of `baseUrl` (its context path,
   * `http://order-service:8040/order-service`) when not given.
   */
  readonly remote?: string;
}

/** Options of `@Retry`. */
export interface RetryOptions {
  /** Tries after the first one. */
  readonly times: number;
  /** The wait before each try; doubled every time. 100 ms by default. */
  readonly delayMs?: number;
}

/** The context of the remote client's decorators. */
const CONTEXTS = ['http-client'];

/** Methods a retry may send again: they change nothing when they arrive twice. */
const IDEMPOTENT = ['GET', 'PUT', 'DELETE'];

declare module '@leyyo/core' {
  interface StereotypeMap {
    /** A class of `@Remote`: a client of a service contract; the contract it extends stays `contract`. */
    remote: true;
  }
}

// The registry is global: a module reloaded in a test finds the stereotype already there.
if (!stereotypes.has('remote')) {
  stereotypes.define('remote', { description: 'A client of a service contract', suffix: 'remote' });
}

const remoteDef = builtin('leyyo.http.Remote', () =>
  defineHost<RemoteOptions>({
    fqn: 'leyyo.http.Remote',
    context: 'http-client',
    stereotype: 'remote',
  }),
);

const timeoutDef = builtin('leyyo.http.Timeout', () =>
  registry.define<number>({
    fqn: 'leyyo.http.Timeout',
    targets: ['method'],
    contexts: CONTEXTS,
    tags: ['http'],
    validate: (timeoutMs) => {
      checkOptions(timeoutMs, undefined);
    },
  }),
);

const durationDef = builtin('leyyo.http.Duration', () =>
  registry.define<DurationThreshold>({
    fqn: 'leyyo.http.Duration',
    targets: ['method'],
    contexts: CONTEXTS,
    tags: ['http'],
    validate: (threshold) => {
      checkOptions(undefined, threshold);
    },
  }),
);

const retryDef = builtin('leyyo.http.Retry', () =>
  registry.define<RetryOptions>({
    fqn: 'leyyo.http.Retry',
    targets: ['method'],
    contexts: CONTEXTS,
    tags: ['http'],
    validate: ({ times, delayMs }) => {
      if (!Number.isInteger(times) || times < 1 || times > 10) {
        throw new DeveloperError('leyyo.http.remote.invalid-retry', '@Retry takes 1 to 10 times', {
          times,
          hint: '@Retry tries a route again a whole number of times, 1 to 10, so a failing service is not hammered without end.',
          fix: 'Give times from 1 to 10, e.g. @Retry({ times: 2 }) or @Retry({ times: 3, delayMs: 200 }); remove @Retry for no retries.',
        });
      }
      checkOptions(delayMs, undefined);
    },
  }),
);

/** The timeout of one route of a remote, over the client's: `@Timeout(10000)`. */
export const Timeout = timeoutDef.factory((timeoutMs: number) => timeoutDef.decorate(timeoutMs));

/** The duration thresholds of one route of a remote: `@Duration({ warnMs: 300 })`. */
export const Duration = durationDef.factory((threshold: DurationThreshold) =>
  durationDef.decorate(threshold),
);

/**
 * Tries a route of a remote again when the server could not be reached, did not answer in time,
 * or answered 502, 503 or 504: `@Retry({ times: 2 })`. Only `GET`, `PUT` and `DELETE`, which
 * change nothing when they arrive twice.
 */
export const Retry = retryDef.factory((options: RetryOptions) => retryDef.decorate(options));

/**
 * Makes a class that extends an HTTP contract (`@HttpApi`) call it on another service: every
 * route method sends its request through an `HttpClient` and answers the route's `@Output` type.
 * A route of `@Version(2)` names its version in `Accept` and in the `Content-Type` of its JSON
 * body (`application/json; version=2`); version 1 names none.
 * A route written again with `return contract(input)` (to add `@Timeout`, `@Retry`, ...) still
 * goes out; a route the class really writes runs as it is. The class is injectable.
 * ```ts
 * @Remote({ baseUrl: () => config.get(OrdersConfig).baseUrl, timeoutMs: 3000 })
 * export class OrderRemote extends OrderApi {}
 * ```
 */
export const Remote = remoteDef.factory(
  (options: RemoteOptions): UniversalDecorator =>
    (value, context) => {
      remoteDef.decorate(options)(value, context);
      context.addInitializer(function (this: unknown) {
        install(this as AnyClass, options);
      });
    },
);

/** The option of a method decorator on a member, if given. */
function optionOf<O>(cls: AnyClass, member: string, def: DecoratorDef<O>): O | undefined {
  const [entry] = registry.decoratorsOf(cls, { def, member });
  return entry?.options as O | undefined;
}

/**
 * Writes a calling method for every route the class does not write itself.
 * @throws {DeveloperError} `leyyo.http.remote.no-routes`, `leyyo.http.remote.unsafe-retry`.
 */
function install(cls: AnyClass, options: RemoteOptions): void {
  const routes = routesOf(cls);
  if (routes.length === 0) {
    throw new DeveloperError(
      'leyyo.http.remote.no-routes',
      `@Remote ${cls.name} has no routes; it extends an @HttpApi contract`,
      {
        target: cls.name,
        hint: '@Remote sends the routes of the @HttpApi contract the class extends; a class without a contract has nothing to send.',
        fix: `Extend the contract of the service: @Remote({ baseUrl: () => config.get(XConfig).baseUrl, timeoutMs: 3000 }) export class ${cls.name} extends OrderApi {}; the contract is an @HttpApi class with @Get/@Post routes.`,
      },
    );
  }
  remoteEndpoints.add(cls, routes, options.baseUrl, options.remote);
  let client: HttpClient | undefined;
  const clientOf = (): HttpClient => {
    // `remote` stays in `rest`: the client has no use for it and leaves it.
    const { baseUrl, ...rest } = options;
    client ??= new HttpClient({
      name: cls.name,
      ...rest,
      baseUrl: typeof baseUrl === 'function' ? baseUrl() : baseUrl,
    });
    return client;
  };
  for (const route of routes) {
    const retry = optionOf(cls, route.member, retryDef);
    if (retry !== undefined && !IDEMPOTENT.includes(route.method)) {
      throw new DeveloperError(
        'leyyo.http.remote.unsafe-retry',
        `@Retry on ${cls.name}.${route.member}: a ${route.method} may change something twice`,
        {
          target: cls.name,
          member: route.member,
          method: route.method,
          hint: `A ${route.method} is not idempotent: when a request timed out it may have been done already, and a retry would do it again.`,
          fix: `Remove @Retry from ${cls.name}.${route.member}; @Retry is only for GET, PUT and DELETE. Retry the call yourself only when the service makes it safe (e.g. an idempotency key).`,
        },
      );
    }
    const call: RemoteCall = {
      route,
      timeoutMs: optionOf(cls, route.member, timeoutDef),
      durationThreshold: optionOf(cls, route.member, durationDef),
      retry,
    };
    // A method the class writes again only to decorate it still returns `contract(input)`, which
    // throws `leyyo.http.not-implemented`; that call goes out. Any other own method stays.
    const proto = cls.prototype as Record<string, unknown>;
    const own = Object.hasOwn(proto, route.member) ? proto[route.member] : undefined;
    Object.defineProperty(proto, route.member, {
      value: function (this: unknown, input?: unknown): unknown {
        if (typeof own === 'function') {
          try {
            const result = own.call(this, input) as unknown;
            return route.eventStream === undefined ? Promise.resolve(result) : result;
          } catch (e) {
            if (!(e instanceof DeveloperError && e.code === 'leyyo.http.not-implemented')) {
              throw e;
            }
          }
        }
        remoteEndpoints.observe(cls, route.member);
        return route.eventStream === undefined
          ? send(clientOf(), call, input)
          : events(clientOf(), call, input);
      },
      writable: true,
      configurable: true,
    });
  }
}

/** What a route method of a remote sends with, gathered once. */
interface RemoteCall {
  readonly route: HttpRoute;
  readonly timeoutMs: number | undefined;
  readonly durationThreshold: DurationThreshold | undefined;
  readonly retry: RetryOptions | undefined;
}

/** Sends one call, tries it again when `@Retry` allows, and casts the answer. */
async function send(client: HttpClient, call: RemoteCall, input: unknown): Promise<unknown> {
  const { route } = call;
  const { path, ...request } = requestOf(route, input);
  const options: HttpRequestOptions = {
    ...request,
    headers: { ...versionHeaders(route, request.body), ...request.headers },
    ...(call.timeoutMs === undefined ? {} : { timeoutMs: call.timeoutMs }),
    ...(call.durationThreshold === undefined ? {} : { durationThreshold: call.durationThreshold }),
  };
  const times = call.retry?.times ?? 0;
  for (let attempt = 0; ; attempt++) {
    let body: unknown;
    try {
      body = (await client.request(route.method, path, options)).body;
    } catch (e) {
      if (attempt >= times || !isRetryable(e)) {
        throw e;
      }
      await wait((call.retry?.delayMs ?? 100) * 2 ** attempt);
      continue;
    }
    // Outside the retries: an answer that breaks the contract does not get better by asking again.
    return answerOf(route, body, { method: route.method, url: `${client.baseUrl}${path}` });
  }
}

/**
 * The events of an `@EventStream` route, each cast to its `@Output` type, as they come. When the
 * connection breaks (or the server cannot be reached for a while) it connects again with the last
 * id in `Last-Event-ID`, after the server's `retry:` (1 second until it sends one, or the delay of
 * `@Retry`), up to 5 times in a row (`@Retry` times); an event resets the count. The server
 * ending the stream ends it; an `error` event is thrown as the error it holds. Breaking off the
 * loop ends the request.
 * @yields {unknown} The data of each event.
 */
async function* events(client: HttpClient, call: RemoteCall, input: unknown): AsyncGenerator {
  const { route } = call;
  const { path, ...request } = requestOf(route, input);
  const given = Object.entries(request.headers ?? {}).find(
    ([name]) => name.toLowerCase() === 'last-event-id',
  );
  const headers = Object.fromEntries(
    Object.entries(request.headers ?? {}).filter(
      ([name]) => name.toLowerCase() !== 'last-event-id',
    ),
  );
  let lastId = given?.[1];
  let retryMs = call.retry?.delayMs ?? EVENT_STREAM_RETRY_MS;
  const times = call.retry?.times ?? EVENT_STREAM_RETRIES;
  const params = { method: route.method, url: `${client.baseUrl}${path}` };
  for (let failures = 0; ;) {
    const controller = new AbortController();
    try {
      const answer = await client.stream(route.method, path, {
        ...request,
        headers: {
          ...versionHeaders(route, request.body),
          ...headers,
          Accept: mediaVersion.of('text/event-stream', route.version),
          ...(lastId === undefined ? {} : { 'Last-Event-ID': lastId }),
        },
        signal: controller.signal,
        ...(call.timeoutMs === undefined ? {} : { timeoutMs: call.timeoutMs }),
        ...(call.durationThreshold === undefined
          ? {}
          : { durationThreshold: call.durationThreshold }),
      });
      const read = eventStreamReader.read(answer.body, (ms) => {
        retryMs = ms;
      });
      for await (const event of read) {
        if (event.id !== undefined) {
          lastId = event.id;
        }
        if (event.event === 'error') {
          throw reviveError(JSON.parse(event.data) as PublicError);
        }
        failures = 0;
        yield answerOf(route, JSON.parse(event.data) as unknown, params);
      }
      return;
    } catch (e) {
      if (failures >= times || !isRetryable(e)) {
        throw e;
      }
      failures++;
      await wait(retryMs);
    } finally {
      controller.abort();
    }
  }
}

/**
 * The version of the route in the media types, from version 2 (`@Version`): `Accept` names it
 * for the answer, `Content-Type` for a JSON body. Version 1 names none, as before versioning;
 * the server reads no version as 1. A header field of the input wins over them.
 */
function versionHeaders(route: HttpRoute, body: unknown): Record<string, string> {
  if (route.version === 1) {
    return {};
  }
  const json = mediaVersion.of('application/json', route.version);
  const isJson =
    typeof body === 'object' &&
    body !== null &&
    !(body instanceof FormData) &&
    !(body instanceof Uint8Array) &&
    !(Symbol.asyncIterator in body);
  return isJson ? { Accept: json, 'Content-Type': json } : { Accept: json };
}

function isRetryable(e: unknown): boolean {
  if (e instanceof HttpClientBodyError) {
    return false;
  }
  return (
    e instanceof HttpClientNetworkError ||
    e instanceof HttpClientTimeoutError ||
    e instanceof BadGatewayError ||
    e instanceof ServiceUnavailableError ||
    e instanceof GatewayTimeoutError
  );
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * The parts of the request: every field of the input where its source says; cookie fields go
 * together as one `Cookie` header, their values URL-encoded.
 * @throws {DeveloperError} `leyyo.http.remote.missing-path-param`, `leyyo.http.remote.cookie-header`.
 */
function requestOf(
  route: HttpRoute,
  input: unknown,
): Pick<HttpRequestOptions, 'query' | 'headers' | 'body'> & { readonly path: string } {
  const values = (typeof input === 'object' && input !== null ? input : {}) as Record<
    string,
    unknown
  >;
  if (route.inputClass === undefined) {
    const hasBody = input !== undefined && !['GET', 'DELETE'].includes(route.method);
    return { path: pathOf(route, {}), ...(hasBody ? { body: input } : {}) };
  }
  const params: Record<string, unknown> = {};
  const query: Record<string, QueryValue> = {};
  const headers: Record<string, string> = {};
  const cookies: string[] = [];
  const body: Record<string, unknown> = {};
  const files: [string, unknown][] = [];
  for (const source of sourcesOf(route, route.inputClass)) {
    const value = values[source.field];
    if (value === undefined) {
      continue;
    }
    switch (source.source) {
      case 'path':
        params[source.field] = value;
        break;
      case 'query':
        query[source.field] = value as QueryValue;
        break;
      case 'header':
        headers[source.key] = textOf(value);
        break;
      case 'cookie':
        cookies.push(`${source.key}=${encodeURIComponent(textOf(value))}`);
        break;
      case 'body':
        body[source.field] = value;
        break;
      case 'upload':
        files.push([source.field, value]);
        break;
    }
  }
  if (cookies.length > 0) {
    if (Object.keys(headers).some((k) => k.toLowerCase() === 'cookie')) {
      throw new DeveloperError(
        'leyyo.http.remote.cookie-header',
        `${route.method} ${route.path} has cookie fields and a Cookie header field; use one`,
        {
          path: route.path,
          hint: '@Cookie fields are sent together as one Cookie header, so a @Header field named Cookie would clash with it.',
          fix: "Keep one form in the input DTO: @Cookie fields (one per cookie), or one @Header('Cookie') field holding the whole header.",
        },
      );
    }
    headers['Cookie'] = cookies.join('; ');
  }
  const hasBody = Object.keys(body).length > 0 || files.length > 0;
  return {
    path: pathOf(route, params),
    query,
    headers,
    ...(hasBody ? { body: files.length === 0 ? body : formOf(body, files) } : {}),
  };
}

/**
 * The route's path with its parameters filled in.
 * @throws {DeveloperError} `leyyo.http.remote.missing-path-param`.
 */
function pathOf(route: HttpRoute, params: Record<string, unknown>): string {
  return route.path.replaceAll(/:([^/]+)/g, (_match, name: string) => {
    const value = params[name];
    if (value === undefined || value === null || value === '') {
      throw new DeveloperError(
        'leyyo.http.remote.missing-path-param',
        `${route.method} ${route.path} needs ${name}`,
        {
          path: route.path,
          param: name,
          hint: `The path ${route.path} has :${name}, so the request cannot be built without its value.`,
          fix: `Give ${name} in the input of the call (not undefined, null or ''), e.g. remote.${route.member}({ ${name}: ... }); the input DTO marks it with @Path.`,
        },
      );
    }
    return encodeURIComponent(textOf(value));
  });
}

/** A value as text: dates in ISO 8601, objects as JSON. */
function textOf(value: unknown): string {
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return value.toString();
  }
  return JSON.stringify(value);
}

/** A multipart form: the files under their fields, the other body fields as text or JSON. */
function formOf(body: Record<string, unknown>, files: readonly [string, unknown][]): FormData {
  const form = new FormData();
  for (const [name, value] of Object.entries(body)) {
    form.append(name, typeof value === 'string' ? value : JSON.stringify(value));
  }
  for (const [name, value] of files) {
    for (const file of Array.isArray(value) ? value : [value]) {
      form.append(name, file as Blob);
    }
  }
  return form;
}

/** The answer cast to the route's `@Output` type; one that does not match is a body error. */
function answerOf(route: HttpRoute, body: unknown, params: Record<string, string>): unknown {
  if (route.output === undefined || body === undefined) {
    return body;
  }
  try {
    return parseInput(body, route.output);
  } catch (e) {
    if (e instanceof ValidationError) {
      throw HttpClientBodyError.from(e, params);
    }
    throw e;
  }
}
