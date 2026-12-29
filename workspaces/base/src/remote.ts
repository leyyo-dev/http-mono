import {
  BadRequestError,
  builtin,
  defineHost,
  DeveloperError,
  Duration,
  durationLimits,
  middlewareChains,
  parseInput,
  registry,
  RuleViolationError,
  Skip,
  stereotypes,
  Timeout,
  TypeMismatchError,
  ValidationError,
  type AnyClass,
  type DecoratorDef,
  type DurationLimits,
  type MiddlewareChain,
  type SkipOptions,
  type UniversalDecorator,
} from '@leyyo/core';
import {
  inputShapes,
  mediaVersion,
  routesOf,
  type HttpRoute,
  type HttpSource,
  routePath,
} from '@leyyo/common-http';
import { retryTool } from '@leyyo/util-retry';
import { remoteServices } from '@leyyo/util-remote';
import { callParams } from './call-params.ts';
import {
  HttpClient,
  jsonOf,
  type HttpClientConfig,
  type HttpRequestOptions,
  type QueryValue,
  upstreamEventError,
} from './client.ts';
import { HttpClientBodyError } from './errors/http-client-body.error.ts';
import { checkOptions } from './provider.ts';
import { publicErrorGuard } from './public-error-guard.ts';
import { remoteEndpoints, type UnsafeRetry } from './remote-endpoints.ts';
import { eventStreamReader } from './event-stream-reader.ts';
import { httpRetry, type RetryOptions } from './retry.ts';
import { FQN } from './leyyo/namespace.ts';

/** Tries of an event stream to connect again in a row, without `@Retry`. */
const EVENT_STREAM_RETRIES = 5;
/** The wait before an event stream connects again, until the server sends its `retry:`. */
const EVENT_STREAM_RETRY_MS = 1000;
/** The shortest wait a server's `retry:` may ask for: a lower one would connect again at once. */
const EVENT_STREAM_MIN_RETRY_MS = 1000;
/** The longest wait between two connections of an event stream, also as it grows. */
const EVENT_STREAM_MAX_RETRY_MS = 60_000;

/**
 * Options of `@Remote`: those of `HttpClient`, with a `baseUrl` that may be read late. With a
 * `service` (`@RemoteService` of `@leyyo/util-remote`) the remote takes the service's address,
 * token, time limit, retry, circuit and `remote` name where it gives none.
 */
export interface RemoteOptions extends Omit<HttpClientConfig, 'baseUrl'> {
  /**
   * The address of the target service. A function is read once, after the config
   * is loaded (at the end of the start, or on the first call):
   * `() => config.get(OrdersConfig).baseUrl`. Required unless `service` gives it.
   */
  readonly baseUrl?: string | (() => string);
  /**
   * The name of the service it calls (`order-service`), reported on the hub as the `remote` of its
   * call endpoints; the first segment of the path of `baseUrl` (its context path,
   * `https://order-service:8040/order-service`) when not given.
   */
  readonly remote?: string;
}

/** The methods whose requests carry no body: their inputs go in the path, the query and the headers. */
const BODILESS_METHODS: readonly string[] = ['HEAD', 'OPTIONS'];

/** The context of the remote client's decorators. */
const CONTEXTS = ['http-client'];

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

const remoteDef = builtin(FQN.of('Remote'), () =>
  defineHost<RemoteOptions>({
    fqn: FQN.of('Remote'),
    context: 'http-client',
    stereotype: 'remote',
  }),
);

const retryDef = builtin(FQN.of('Retry'), () =>
  registry.define<RetryOptions, 'method'>({
    fqn: FQN.of('Retry'),
    targets: ['method'],
    contexts: CONTEXTS,
    tags: ['http'],
    validate: (options) => {
      httpRetry.check(options);
    },
  }),
);

/**
 * Tries a route of a remote again when the server could not be reached, did not answer in time,
 * or answered 502, 503 or 504: `@Retry({ times: 2 })`, over the `retry` of `@Remote`; the policy
 * of `HttpClient`'s `retry`. Only `GET`, `PUT` and `DELETE` (and the other idempotent methods)
 * unless `methods` names the route's method.
 */
export const Retry = retryDef.factory((options: RetryOptions) => retryDef.decorate(options));

/**
 * Makes a class that extends an HTTP contract (`@HttpApi`) call it on another service: every
 * route method sends its request through an `HttpClient` and answers the route's `@Output` type.
 * A route of `@Version(2)` names its version in `Accept` and in the `Content-Type` of its JSON
 * body (`application/json; version=2`); version 1 names none.
 * A `@Head` or `@Options` route sends its input in the path, the query and the headers, never a
 * body; a `@Head` route gives back `undefined` (its answer has no body), an `@Options` route its
 * decoded body when the server sends one with a content type, else `undefined`.
 * A route written again with `return contract(input)` (to add `@Timeout`, `@Retry`, ...) still
 * goes out; a route the class really writes runs as it is. The class is injectable.
 * ```ts
 * @Remote({ baseUrl: () => config.get(OrdersConfig).baseUrl, timeoutMs: 3000 })
 * export class OrderRemote extends OrderApi {}
 *
 * // the service defined once (`@RemoteService` of `@leyyo/util-remote`), shared by its clients
 * @Remote(OrderService)
 * export class OrderRemote extends OrderApi {}
 * ```
 * @throws {DeveloperError} `leyyo.http.client.missing-base-url`, `leyyo.util.remote.not-a-service`,
 * `leyyo.http.remote.no-routes` as the class is defined; `leyyo.http.remote.unsafe-retry` at the
 * end of the start, with every such route, and at a call;
 * `leyyo.http.remote.body-not-allowed` when a `HEAD` or `OPTIONS` call has body fields.
 */
export const Remote = remoteDef.factory(
  (given: RemoteOptions | AnyClass): UniversalDecorator<'class'> =>
    (value, context) => {
      const options: RemoteOptions = typeof given === 'function' ? { service: given } : given;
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
 * The time limit of a route: the `@Timeout` of the core on the method, else on the class (unless
 * the method leaves it out with `@Skip(Timeout)`); the client's when neither has one. The
 * interceptor of `@Timeout` does not run here, so a slow call throws `HttpClientTimeoutError`.
 */
function timeoutOf(cls: AnyClass, member: string): number | undefined {
  const uses = registry.decoratorsOf(cls, { def: Timeout });
  const own = uses.findLast((e) => e.member === member);
  if (own !== undefined) {
    return own.options as number;
  }
  const isSkipped = registry
    .decoratorsOf(cls, { def: Skip, member })
    .some((e) => (e.options as SkipOptions).middleware.some((m) => m === Timeout));
  return isSkipped
    ? undefined
    : (uses.findLast((e) => e.member === undefined)?.options as number | undefined);
}

/** The duration limits of a route: `@Duration` of the class, then of the method, key by key. */
function limitsOf(cls: AnyClass, member: string): DurationLimits | undefined {
  const uses = registry.decoratorsOf(cls, { def: Duration });
  const of = (m: string | undefined): DurationLimits | undefined =>
    uses.findLast((e) => e.member === m)?.options as DurationLimits | undefined;
  const [ofClass, ofMethod] = [of(undefined), of(member)];
  return ofClass === undefined && ofMethod === undefined
    ? undefined
    : durationLimits.merge(ofClass, ofMethod);
}

/**
 * Writes a calling method for every route the class does not write itself.
 * @throws {DeveloperError} `leyyo.http.remote.no-routes`, `leyyo.http.partial-path-param` for a
 * route whose path has a part like `:name.ext`.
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
  const service = options.service === undefined ? undefined : remoteServices.get(options.service);
  const baseUrl = options.baseUrl ?? service?.baseUrl;
  if (baseUrl === undefined) {
    throw new DeveloperError(
      'leyyo.http.client.missing-base-url',
      `@Remote ${cls.name} needs baseUrl or a service`,
      {
        target: cls.name,
        ...(service === undefined ? {} : { service: service.fqn }),
        hint: 'baseUrl is the root every route of the remote is added to.',
        fix: `Name the service: @Remote(StockService), where @RemoteService({ baseUrl: () => config.get(XConfig).baseUrl }) export class StockService {}; or give the address: @Remote({ baseUrl: () => config.get(XConfig).baseUrl }) export class ${cls.name} extends StockApi {}.`,
      },
    );
  }
  for (const route of routes) {
    if (route.partialParams.length > 0) {
      throw new DeveloperError(
        'leyyo.http.partial-path-param',
        `@Remote ${cls.name}.${route.member} has a path parameter that is not a whole part of the path: ${route.partialParams.join(', ')}`,
        {
          target: cls.name,
          member: route.member,
          path: route.path,
          parts: route.partialParams,
          hint: 'A :param is a whole part of the path with a name of letters, digits and _; the server closes a route with :name.ext or :from-:to, so the remote could never reach it.',
          fix: `Make each parameter a part of its own in the contract: '/files/:name' with the extension in the name, or '/range/:from/:to'.`,
        },
      );
    }
  }
  let client: HttpClient | undefined;
  const clientOf = (): HttpClient => {
    // `remote` stays in `rest`: the client has no use for it and leaves it.
    const { baseUrl: own, ...rest } = options;
    client ??= new HttpClient({
      // With a service the client is named after it, so every remote of it shares its metrics.
      ...(service === undefined ? { name: cls.name } : {}),
      // A contract of `@leyyo/common-http` is served by a service of the same system: it gets the
      // context and its errors are revived, unless the remote says otherwise.
      audience: 'internal',
      ...rest,
      ...(own === undefined ? {} : { baseUrl: typeof own === 'function' ? own() : own }),
    });
    return client;
  };
  // A route the class writes itself may never go out through the client; one with `@Retry` does,
  // it is written again only to be decorated.
  const sent = routes.filter(
    (r) =>
      !Object.hasOwn(cls.prototype as object, r.member) ||
      optionOf(cls, r.member, retryDef) !== undefined,
  );
  const unsafeRetries = routes.flatMap((route): UnsafeRetry[] => {
    const retry = optionOf(cls, route.member, retryDef);
    return retry === undefined || httpRetry.allows(retry, route.method)
      ? []
      : [{ route: `${cls.name}.${route.member}`, method: route.method }];
  });
  remoteEndpoints.add({
    cls,
    routes,
    baseUrl,
    remote: options.remote ?? service?.remote,
    withoutTimeout: () => {
      const own = clientOf();
      return sent
        .map((r) => r.member)
        .filter((m) => own.timeoutOf(timeoutOf(cls, m)) === undefined);
    },
    unsafeRetries,
  });
  for (const route of routes) {
    const retry = optionOf(cls, route.member, retryDef);
    const call: RemoteCall = {
      route,
      timeoutMs: timeoutOf(cls, route.member),
      durationLimits: limitsOf(cls, route.member),
      retry,
      unsafeRetry: unsafeRetries.find((u) => u.route === `${cls.name}.${route.member}`),
    };
    // The core takes a part of a millisecond, the client whole ones: told here, not at the call.
    checkOptions(call.timeoutMs, undefined);
    // A method the class writes again only to decorate it still returns `contract(input)`, which
    // throws `leyyo.http.not-implemented`; that call goes out. Any other own method stays.
    const proto = cls.prototype as Record<string, unknown>;
    const own = Object.hasOwn(proto, route.member) ? proto[route.member] : undefined;
    // The middleware of the `http-client` context (http-8), planned on the first call, after the
    // application's `pipeline.use` of its start.
    let chain: MiddlewareChain | undefined;
    const chainOf = (): MiddlewareChain =>
      (chain ??= middlewareChains.compile(cls, route.member, 'http-client'));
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
        const planned = chainOf();
        if (route.eventStream === undefined) {
          return planned.run(input, (ctx) => send(clientOf(), call, input, ctx?.signal));
        }
        return planned.middleware.length === 0
          ? events(clientOf(), call, input)
          : chainedEvents(planned, clientOf(), call, input);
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
  readonly durationLimits: DurationLimits | undefined;
  readonly retry: RetryOptions | undefined;
  /** Set when `@Retry` leaves out the method: the call is refused, nothing is sent. */
  readonly unsafeRetry: UnsafeRetry | undefined;
}

/**
 * Refuses the call of a route whose `@Retry` leaves out its method: the start tells of it, but a
 * remote loaded after the start, or used without one, is told here.
 * @throws {DeveloperError} `leyyo.http.remote.unsafe-retry`.
 */
function checkRetry(call: RemoteCall): void {
  if (call.unsafeRetry !== undefined) {
    throw remoteEndpoints.unsafeRetryOf([call.unsafeRetry]);
  }
}

/**
 * Sends one call (tried again as `@Retry`, else the `retry` of `@Remote`, says) and casts the
 * answer.
 */
async function send(
  client: HttpClient,
  call: RemoteCall,
  input: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  checkRetry(call);
  const { route } = call;
  const { path, ...request } = requestOf(route, input);
  const options: HttpRequestOptions = {
    ...request,
    headers: { ...mediaHeaders(route, request.body), ...request.headers },
    ...(call.timeoutMs === undefined ? {} : { timeoutMs: call.timeoutMs }),
    ...(call.durationLimits === undefined ? {} : { durationLimits: call.durationLimits }),
    ...(call.retry === undefined ? {} : { retry: call.retry }),
    // The signal of the middleware's context: an interceptor that ends the call aborts it.
    ...(signal === undefined ? {} : { signal }),
  };
  const { headers, body } = await client.request(route.method, path, options);
  // A `HEAD` answers without a body (RFC 9110 9.3.2): its method gives back `undefined`, as the
  // remote gives back no headers of any route; read them with `HttpClient`'s `head`. An `OPTIONS`
  // without a content type has nothing to decode either.
  if (route.method === 'HEAD' || (route.method === 'OPTIONS' && !('content-type' in headers))) {
    return undefined;
  }
  // Outside the retries: an answer that breaks the contract does not get better by asking again.
  return answerOf(route, body, { method: route.method, url: `${client.baseUrl}${path}` });
}

/**
 * The events of an `@EventStream` route after its middleware: the enrichers and checks run before
 * the stream opens, and the interceptors around its opening (not around every event); what the
 * chain gives back is read as the stream.
 * @yields {unknown} The data of each event.
 */
async function* chainedEvents(
  planned: MiddlewareChain,
  client: HttpClient,
  call: RemoteCall,
  input: unknown,
): AsyncGenerator {
  const stream = await planned.run(input, () =>
    Promise.resolve(events(client, call, input) as AsyncIterable<unknown>),
  );
  yield* stream as AsyncIterable<unknown>;
}

/**
 * The events of an `@EventStream` route, each cast to its `@Output` type, as they come. When the
 * connection breaks (or the server cannot be reached for a while) it connects again with the last
 * id in `Last-Event-ID`, after the server's `retry:` (1 second until it sends one, or the delay of
 * `@Retry`), up to 5 times in a row (`@Retry` times); an event resets the count. Only a route whose
 * method is idempotent (GET, ...) connects again, or one whose `@Retry` names its method; a POST
 * or PATCH stream is sent once, since a reconnect would send it again. A server's
 * `retry:` is taken between 1 and 60 seconds, and the wait doubles with every connection that
 * broke within a minute (up to 60 seconds), events or not: a server that sends `retry: 0` and one
 * event per connection cannot make the client connect again and again at once. The server
 * ending the stream ends it; an `error` event is thrown as the error it holds. Breaking off the
 * loop ends the request.
 * @yields {unknown} The data of each event.
 */
async function* events(client: HttpClient, call: RemoteCall, input: unknown): AsyncGenerator {
  checkRetry(call);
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
  // A stream that may change something on the server (a POST, a PATCH) is sent once: a reconnect
  // would send it again. It connects again only when its `@Retry` names the method, as for a call.
  const mayReconnect =
    call.retry === undefined
      ? httpRetry.idempotentMethods.includes(route.method)
      : httpRetry.allows(call.retry, route.method);
  const times = mayReconnect ? (call.retry?.times ?? EVENT_STREAM_RETRIES) : 0;
  const params = { method: route.method, url: `${client.baseUrl}${path}` };
  // Connections in a row that broke before they lasted the longest wait; the wait doubles with each.
  let breaks = 0;
  for (let failures = 0; ;) {
    const controller = new AbortController();
    const startedAt = Date.now();
    try {
      const answer = await client.stream(route.method, path, {
        ...request,
        headers: {
          ...mediaHeaders(route, request.body),
          ...headers,
          Accept: mediaVersion.of('text/event-stream', route.version),
          ...(lastId === undefined ? {} : { 'Last-Event-ID': lastId }),
        },
        signal: controller.signal,
        // The loop below connects again; the client's retry would try a second time inside it.
        retry: false,
        ...(call.timeoutMs === undefined ? {} : { timeoutMs: call.timeoutMs }),
        ...(call.durationLimits === undefined ? {} : { durationLimits: call.durationLimits }),
      });
      const read = eventStreamReader.read(
        answer.body,
        (ms) => {
          retryMs = Math.min(Math.max(ms, EVENT_STREAM_MIN_RETRY_MS), EVENT_STREAM_MAX_RETRY_MS);
        },
        params,
      );
      for await (const event of read) {
        if (event.id !== undefined) {
          lastId = event.id;
        }
        if (event.event === 'error') {
          throw errorOf(client, event.data, params);
        }
        failures = 0;
        yield answerOf(route, dataOf(event.data, params), params);
      }
      return;
    } catch (e) {
      if (failures >= times || !httpRetry.isRetryable(e)) {
        throw e;
      }
      failures++;
      if (Date.now() - startedAt >= EVENT_STREAM_MAX_RETRY_MS) {
        breaks = 0;
      }
      const waitMs = Math.min(Math.max(retryMs, 1) * 2 ** breaks, EVENT_STREAM_MAX_RETRY_MS);
      breaks++;
      await retryTool.wait(waitMs);
    } finally {
      controller.abort();
    }
  }
}

/**
 * The media types of a request: the version of the route from version 2 (`@Version`), `Accept`
 * for the answer and `Content-Type` for a JSON body, and the first of the route's
 * `bodyMediaTypes` (`@RouteDoc`) as the type of a JSON body (`application/merge-patch+json` for
 * a PATCH of an entity). Version 1 with no `bodyMediaTypes` names none, as before versioning; the
 * server reads no version as 1. A header field of the input wins over them.
 */
function mediaHeaders(route: HttpRoute, body: unknown): Record<string, string> {
  const [bodyType = 'application/json'] = route.doc?.bodyMediaTypes ?? [];
  if (route.version === 1 && bodyType === 'application/json') {
    return {};
  }
  const isJson =
    typeof body === 'object' &&
    body !== null &&
    !(body instanceof FormData) &&
    !(body instanceof Uint8Array) &&
    !(Symbol.asyncIterator in body);
  const accept =
    route.version === 1 ? {} : { Accept: mediaVersion.of('application/json', route.version) };
  return isJson ? { ...accept, 'Content-Type': mediaVersion.of(bodyType, route.version) } : accept;
}

/**
 * The parts of the request: every field of the input where its source says; cookie fields go
 * together as one `Cookie` header, their values URL-encoded. A `HEAD` or `OPTIONS` sends no body.
 * @throws {DeveloperError} `leyyo.http.remote.missing-path-param`, `leyyo.http.remote.cookie-header`,
 * `leyyo.http.remote.body-not-allowed`.
 */
function requestOf(
  route: HttpRoute,
  input: unknown,
): Pick<HttpRequestOptions, 'query' | 'headers' | 'body'> & { readonly path: string } {
  const values = (typeof input === 'object' && input !== null ? input : {}) as Record<
    string,
    unknown
  >;
  // The same shape as the server's: a class's sources, or the fields of an interface input read
  // from its record in `types.json` (a path field by its name, the rest by the method).
  const shape = inputShapes.of(route);
  const defaultSource = inputShapes.defaultSourceOf(route.method);
  if (shape.kind !== 'fields') {
    return valueRequestOf(route, input, defaultSource);
  }
  const params: Record<string, unknown> = {};
  const query: Record<string, QueryValue> = {};
  const headers: Record<string, string> = {};
  const cookies: string[] = [];
  const body: Record<string, unknown> = {};
  const files: [string, unknown][] = [];
  for (const source of shape.sources) {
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
  if (hasBody && BODILESS_METHODS.includes(route.method)) {
    const fields = [...Object.keys(body), ...files.map(([field]) => field)];
    throw new DeveloperError(
      'leyyo.http.remote.body-not-allowed',
      `${route.method} ${route.path} sends no body, but its input has body fields: ${fields.join(', ')}`,
      {
        path: route.path,
        method: route.method,
        fields,
        hint: `A ${route.method} request carries no body; its input goes in the path, the query and the headers.`,
        fix: `Mark the fields with @Query (the default of ${route.method}), @Header or @Path in the input DTO, not with @Body or @Upload.`,
      },
    );
  }
  return {
    path: pathOf(route, params),
    query,
    headers,
    ...(hasBody ? { body: files.length === 0 ? body : formOf(body, files) } : {}),
  };
}

/**
 * The parts of the request of an input without recorded fields (a type without a record in
 * `types.json`, or none): the path parameters taken from an object input by name, as the server
 * adds them to it; the rest of it the query for `GET`, `HEAD`, `DELETE` and `OPTIONS`, the body for
 * the others. A
 * value that is not an object goes to the body as it is, never to the query.
 * @throws {DeveloperError} `leyyo.http.remote.missing-path-param`.
 */
function valueRequestOf(
  route: HttpRoute,
  input: unknown,
  defaultSource: HttpSource,
): Pick<HttpRequestOptions, 'query' | 'body'> & { readonly path: string } {
  const isObject = typeof input === 'object' && input !== null && !Array.isArray(input);
  if (!isObject) {
    const hasBody = input !== undefined && defaultSource === 'body';
    return { path: pathOf(route, {}), ...(hasBody ? { body: input } : {}) };
  }
  const values = input as Record<string, unknown>;
  const path = pathOf(route, values);
  const rest = Object.fromEntries(
    Object.entries(values).filter(([key]) => !route.params.includes(key)),
  );
  if (defaultSource === 'query') {
    return { path, query: rest as Record<string, QueryValue> };
  }
  // A body of plain bytes, a stream or a form is sent as it is; only a record loses its path fields.
  const isRecord = Object.getPrototypeOf(input) === Object.prototype;
  return { path, body: isRecord ? rest : input };
}

/**
 * The route's path with its parameters filled in, each URL-encoded: a parameter (`:id`,
 * `:id(\\d+)`) as one part, a wildcard (`*path`) as its parts, the slashes between them kept.
 * @throws {DeveloperError} `leyyo.http.remote.missing-path-param`.
 * @throws {BadRequestError} for a value `.` or `..`, which would leave the route, an empty part of
 * a wildcard, and a value the pattern of its parameter does not take.
 */
function pathOf(route: HttpRoute, params: Record<string, unknown>): string {
  return route.path
    .split('/')
    .map((segment) => {
      const [part] = routePath.parse(segment);
      if (part === undefined || (part.kind !== 'param' && part.kind !== 'wildcard')) {
        return segment;
      }
      const { name } = part;
      const value = params[name];
      if (value === undefined || value === null || value === '') {
        throw new DeveloperError(
          'leyyo.http.remote.missing-path-param',
          `${route.method} ${route.path} needs ${name}`,
          {
            path: route.path,
            param: name,
            hint: `The path ${route.path} has ${segment}, so the request cannot be built without its value.`,
            fix: `Give ${name} in the input of the call (not undefined, null or ''), e.g. remote.${route.member}({ ${name}: ... }); the input DTO marks it with @Path.`,
          },
        );
      }
      const text = textOf(value);
      // A wildcard is the rest of the path: its own slashes stay, its parts are encoded.
      const texts = part.kind === 'wildcard' ? text.split('/') : [text];
      if (texts.some((i) => i === '.' || i === '..' || i === '')) {
        // `encodeURIComponent` leaves dots as they are, and every URL parser reads a segment `.` or
        // `..` (also as `%2E`) as a step up: `/orders/../cancel` would go to `/cancel` with the
        // service token. The value comes from the input of the call (often from a caller), so it is a
        // bad request, never sent; the value itself stays out of the error.
        throw new BadRequestError(
          `${route.method} ${route.path}: ${name} cannot be . or .., nor have an empty part`,
          { path: route.path, param: name },
        );
      }
      if (routePath.patternOf(part)?.test(text) === false) {
        // The server would answer through another route, or none: never sent.
        throw new BadRequestError(
          `${route.method} ${route.path}: ${name} does not match the pattern of its place`,
          { path: route.path, param: name },
        );
      }
      return texts.map((i) => encodeURIComponent(i)).join('/');
    })
    .join('/');
}

/**
 * A value as text: dates in ISO 8601, objects as JSON.
 * @see ISO 8601
 */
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
  return jsonOf(value);
}

/** A multipart form: the files under their fields, the other body fields as text or JSON. */
function formOf(body: Record<string, unknown>, files: readonly [string, unknown][]): FormData {
  const form = new FormData();
  for (const [name, value] of Object.entries(body)) {
    form.append(name, typeof value === 'string' ? value : jsonOf(value));
  }
  for (const [name, value] of files) {
    for (const file of Array.isArray(value) ? value : [value]) {
      form.append(name, file as Blob);
    }
  }
  return form;
}

/**
 * The JSON of an event's `data:`.
 * @throws {HttpClientBodyError} The data is not JSON.
 */
function dataOf(data: string, params: Record<string, string>): unknown {
  try {
    return JSON.parse(data) as unknown;
  } catch (e) {
    throw HttpClientBodyError.from(e, callParams.of({ ...params, $sensitive: { body: data } }));
  }
}

/**
 * The error an `error` event carries: its public error revived as `upstreamEventError` allows (an
 * `internal` client, a known class with an error status, a 401 or 403 only when passed on), else
 * `HttpClientUpstreamError`; data that is not JSON or not a public error (`name`, `message`,
 * `params`) is a body this client cannot read.
 */
function errorOf(client: HttpClient, data: string, params: Record<string, string>): Error {
  const body = dataOf(data, params);
  if (publicErrorGuard.is(body)) {
    return upstreamEventError(client, body, params);
  }
  return new HttpClientBodyError(callParams.of({ ...params, $sensitive: { body } }));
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
      // What the answer broke, by path and type name: a renamed field shows as `$.total: expected
      // integer, got undefined` instead of a bare "Input is not valid" (common-1730). The values
      // stay in the wrapped error.
      const mismatches = e.items.flatMap((i) =>
        i instanceof TypeMismatchError
          ? [
              `${i.path}: expected ${String(i.params['expected'])}, got ${String(i.params['actual'])}`,
            ]
          : i instanceof RuleViolationError
            ? [`${i.path}: breaks ${String(i.params['rule'])}`]
            : [],
      );
      throw HttpClientBodyError.from(
        e,
        callParams.of({ ...params, ...(mismatches.length === 0 ? {} : { mismatches }) }),
      );
    }
    throw e;
  }
}
