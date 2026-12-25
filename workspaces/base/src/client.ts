import type { AnyClass, BaseError } from '@leyyo/core';
import {
  attachGuard,
  BadRequestError,
  BaseError as BaseErrorClass,
  callDeadline,
  CallDeadlineError,
  callSignal,
  config,
  correlation,
  DeveloperError,
  type ErrorParams,
  HttpError,
  httpErrorRegistry,
  propagation,
  provider,
  type PublicError,
  transportPolicy,
  type TransportInsecure,
} from '@leyyo/core';
import { viaHeader } from '@leyyo/common-http';
import { callParams } from './call-params.ts';
import type { AddressGuardOptions } from './address-guard.ts';
import { HttpClientDefaultConfig } from './config/http-client-default.config.ts';
import { HttpClientAddressRefusedError } from './errors/http-client-address-refused.error.ts';
import { HttpClientInsecureAddressError } from './errors/http-client-insecure-address.error.ts';
import { HttpClientBodyError } from './errors/http-client-body.error.ts';
import { publicErrorGuard } from './public-error-guard.ts';
import { HttpClientCanceledError } from './errors/http-client-canceled.error.ts';
import { HttpClientNetworkError } from './errors/http-client-network.error.ts';
import { HttpClientRequestInvalidError } from './errors/http-client-request-invalid.error.ts';
import { HttpClientResponseTooLargeError } from './errors/http-client-response-too-large.error.ts';
import { HttpClientTimeoutError } from './errors/http-client-timeout.error.ts';
import { HttpClientUpstreamError } from './errors/http-client-upstream.error.ts';
import { HttpAudienceItems, type HttpAudience } from './http-audience.ts';
import { chunkReader } from './chunk-reader.ts';
import { droppedStreams } from './dropped-streams.ts';
import type { DurationKind } from './duration-kind.ts';
import type { HttpMethod } from './http-method.ts';
import { oidcTokenCaches } from './oidc-token-cache.ts';
import { httpClients } from './clients.ts';
import { httpClientMetrics } from './metrics.ts';
import {
  checkMaxResponseBytes,
  checkOptions,
  checkStreamIdleTimeout,
  DEFAULT_MAX_RESPONSE_BYTES,
  isLocalFailure,
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  HttpClientProvider,
  type DurationThreshold,
  type HttpClientReply,
  type HttpClientRequest,
} from './provider.ts';
import { circuits, type Circuit, type CircuitOptions } from '@leyyo/util-circuit';
import { remoteServices, type TokenProvider } from '@leyyo/util-remote';

import type { RefusableTokenProvider } from './refusable-token-provider.ts';
export type { TokenProvider };
import { httpRetry, type RetryOptions } from './retry.ts';

/** Response header that carries the duration of the request in milliseconds. */
export const DURATION_HEADER_KEY = 'leyyo-duration-ms';
/** Response header that carries the kind of the duration: `expected`, `warn` or `error`. */
export const DURATION_KIND_HEADER_KEY = 'leyyo-duration-kind';

/** The most bytes of the body of an error status that `stream` reads: 64 KiB. */
const MAX_ERROR_BODY_BYTES = 64 * 1024;

/** An http(s) address without credentials, a query or a fragment. */
export const HTTP_URL_PATTERN = /^https?:\/\/[^/?#@]+(\/[^?#]*)?$/;

/**
 * The user and password of HTTP Basic authentication (RFC 7617).
 * @see RFC 7617
 */
export interface BasicCredentials {
  /** The user; it cannot hold a `:`. */
  readonly user: string;
  readonly password: string;
}

/** Gives the Basic credentials when a request goes out, so a secret can be read late. */
export type BasicAuthProvider = () =>
  BasicCredentials | undefined | Promise<BasicCredentials | undefined>;

/**
 * A request as it goes out, handed to a `RequestSigner` before each try: the method, the full
 * URL with its query, the headers (without `Authorization`) and the encoded body.
 */
export interface SignableRequest {
  readonly method: HttpMethod;
  /** The full URL with its query, as sent. */
  readonly url: string;
  /** The headers as sent, without `Authorization`; `Content-Type` is set already. */
  readonly headers: Readonly<Record<string, string>>;
  /** The encoded body; `undefined` without a body or when it is a stream (`isStreamBody`). */
  readonly body?: Uint8Array;
  /** Whether the body is a stream, sent as it comes and not known to the signer. */
  readonly isStreamBody: boolean;
  /** The time limit of the request, for a signer that reads its credentials first. */
  readonly timeoutMs?: number;
}

/**
 * Signs a request for a provider whose authorization is not a bearer token or Basic credentials
 * (AWS SigV4, Tencent TC3, Azure HMAC, iyzico `IYZWSv2`, Huawei WSSE, ...): gives the headers to
 * add, `Authorization` among them, called again for every try so a timestamp is always fresh.
 * A header it gives replaces one of the same name (in any case).
 */
export type RequestSigner = (
  request: SignableRequest,
) => Readonly<Record<string, string>> | Promise<Readonly<Record<string, string>>>;

/** A value of the query; a list is written once per item, `undefined` and `null` are left out. */
export type QueryValue =
  string | number | boolean | null | undefined | readonly (string | number | boolean)[];

/** Options of an `HttpClient`, one per target service. */
export interface HttpClientConfig {
  /**
   * The name of the target in the metrics (`remote` of `http_client_requests_total`): a fixed
   * word such as the service's name, never an address or an id. `main` when not given; a
   * `@Remote` gives its class name.
   */
  readonly name?: string;
  /**
   * The address of the target service, e.g. `https://gateway/order-service`; without a query and
   * without credentials (`user:password@`), which go through `basicAuth`, `tokenProvider` or
   * `headers`. Required unless `service` gives it.
   */
  readonly baseUrl?: string;
  /**
   * The service it calls, a class of `@RemoteService` (`@leyyo/util-remote`): its `baseUrl`,
   * `timeoutMs`, `retry`, its token (when the client gives neither `tokenProvider` nor
   * `basicAuth`) and its circuit, one per service whatever client calls it, named after the FQN
   * of the class. The options of the client win over the service's; the client is named after the
   * service's `remote`, else its FQN.
   */
  readonly service?: AnyClass;
  /**
   * Timeout of every request of this client, the provider's by default: the whole of a try of
   * `request` (until its body is read), the time until the headers of `stream`.
   */
  readonly timeoutMs?: number;
  /**
   * The most bytes of an answer's body a request of this client reads; the provider's by
   * default, else 10 MiB. A larger answer fails with `HttpClientResponseTooLargeError`.
   */
  readonly maxResponseBytes?: number;
  /**
   * The longest wait for the next chunk of the body of `stream`; the provider's by default, else
   * `DEFAULT_STREAM_IDLE_TIMEOUT_MS` (60 seconds), `0` waits without a limit. A stream that stays
   * silent longer fails with `HttpClientTimeoutError` (an event stream connects again). A stream
   * whose server sends nothing for minutes without keep-alives needs a larger value.
   */
  readonly streamIdleTimeoutMs?: number;
  /** Headers sent with every request. */
  readonly headers?: Readonly<Record<string, string>>;
  /**
   * Gives the token sent as `Authorization: Bearer ...`; only for our own services.
   * @see RFC 6750
   */
  readonly tokenProvider?: TokenProvider;
  /**
   * Credentials sent as `Authorization: Basic ...`, for a third party that wants them (Apache
   * Druid, Apache Pinot); a function is called for every request. Not together with
   * `tokenProvider`.
   */
  readonly basicAuth?: BasicCredentials | BasicAuthProvider;
  /**
   * Signs every request, for a third party with its own scheme in `Authorization` or in other
   * headers; not together with `tokenProvider` or `basicAuth`.
   */
  readonly signer?: RequestSigner;
  /**
   * Sends the `Authorization` header of `tokenProvider` or `basicAuth` and the headers of
   * `signer`; `true` by default.
   */
  readonly shouldSendToken?: boolean;
  /**
   * Who the client calls. `internal`, a service of the same system: it gets the call's context
   * (the correlation id, `baggage`, `Request-Timeout`, `Via`) and its error answers are revived as
   * their own classes. `external`, a third party (a vendor API, a webhook): it gets none of the
   * context, and its error answers become the class of their status. `internal` by default when
   * `service` or `tokenProvider` is given, `external` otherwise.
   */
  readonly audience?: HttpAudience;
  /**
   * Sends the correlation id of the active context; by default for an `internal` audience only.
   */
  readonly shouldSendCorrelationId?: boolean;
  /**
   * Sends the context fields marked `propagate` in the W3C `baggage` header, after the entries the
   * request already has, the time the call has left (`Request-Timeout`: the smaller of its
   * deadline and the request's `timeoutMs`) and the hops of the call with this service last
   * (`Via`). Follows `shouldSendCorrelationId` by default, which follows the `audience`.
   */
  readonly shouldPropagate?: boolean;
  /**
   * Passes a 401 or 403 of the remote on to this service's caller as it is (`UnauthorizedError`,
   * `ForbiddenError`, or the remote's own class of that status). Otherwise it is
   * `HttpClientUpstreamError` (502): the remote refused this service, not the caller, and a
   * vendor's 401 must not sign the caller out. `true` by default for an `internal` audience (a
   * service of the same system that judges the caller's own token), `false` for `external`.
   */
  readonly shouldPassAuthErrors?: boolean;
  /** Thresholds of every request of this client; the provider's by default. */
  readonly durationThreshold?: DurationThreshold;
  /**
   * Gives back an answer of an error status (400 or more) with its body, as `HttpResponse`,
   * instead of throwing its `HttpError`: for a driver that maps the target's own error answers (a
   * database's error codes in its body) rather than the status (http-10). A 502, 503 or 504 is
   * still tried again as `retry` says and counts toward the circuit; the answer of the last try is
   * given back. Failures without an answer (timeouts, the network, a cancel, a body too large)
   * still throw. `false` by default; a request may give its own.
   */
  readonly shouldReturnErrorStatus?: boolean;
  /**
   * Tries every request of the methods it names again (`GET`, `HEAD`, `PUT`, `DELETE`, `OPTIONS`
   * by default) when the server could not be reached, did not answer in time, or answered 502,
   * 503 or 504: `retry: { times: 2 }`. Requests of other methods go once; a request may give its
   * own `retry`.
   */
  readonly retry?: RetryOptions;
  /**
   * Guards the client with a circuit of `@leyyo/util-circuit`: when its requests fail too often
   * (the server not reached, no answer in time, 502, 503, 504; a 4xx never counts), the next
   * ones fail at once with `CircuitOpenError` for `openMs`, then a few trial requests close it.
   * Each try of a retry goes through it; an open circuit is never tried again, and a request whose
   * later try meets it answers the failure of its earlier try (a time limit stays a 504). Named after the
   * client unless `name` is given; clients of one name share it.
   */
  readonly circuit?: CircuitOptions & { readonly name?: string };
  /**
   * Connects only to public addresses, for a client whose URLs a user gave (a webhook, an import
   * from a link): an IP in the URL, or one a host name resolves to, that is loopback, private,
   * link-local (the metadata service of a cloud), shared, multicast or reserved fails with
   * `HttpClientAddressRefusedError` before anything is sent, and the socket connects to the
   * address that was checked. `true`, or `{ allowHosts }` for host names let through. Needs a
   * provider that supports it (`supportsAddressGuard`); off by default.
   */
  readonly addressGuard?: boolean | AddressGuardOptions;
  /**
   * The exception of the client from the transport policy of `@leyyo/core` (`transportPolicy`): an
   * `http://` `baseUrl` off loopback is refused at construction
   * (`leyyo.core.transport.refused`) unless the client has it, `insecure: { reason: 'mTLS by the
   * mesh' }`. The reason is required in `staging` and `production`; every exception is warned about
   * once and listed in the health output (`transport-exceptions`). An `http://` address on loopback
   * (`localhost`, `127.0.0.1`, `::1`) needs none.
   * @see RFC 9325
   */
  readonly insecure?: TransportInsecure;
}

/** Options of one request. */
export interface HttpRequestOptions {
  readonly query?: Readonly<Record<string, QueryValue>>;
  readonly headers?: Readonly<Record<string, string>>;
  /**
   * Sent as JSON; a `Uint8Array` or a string is sent as it is, a `FormData` as a multipart form,
   * an async iterable of bytes (a `Readable` of Node.js, a `ReadableStream`) as it comes, without
   * being read whole first (`application/octet-stream` by default). A string goes as `text/plain`
   * unless a `Content-Type` header says otherwise. A stream is read once: the request is not sent
   * again.
   */
  readonly body?: unknown;
  /**
   * The time limit of one try, over the client's: until the body is read for `request`, until
   * the headers for `stream`. It ends in `HttpClientTimeoutError`.
   */
  readonly timeoutMs?: number;
  /**
   * The most bytes of the answer's body this request reads, over the client's; the body of
   * `stream` is not limited, but for an error status (64 KiB of it are read).
   */
  readonly maxResponseBytes?: number;
  /**
   * The longest wait for the next chunk of the body of `stream`, over the client's; `0` waits
   * without a limit.
   */
  readonly streamIdleTimeoutMs?: number;
  /**
   * Cancels the request; it then fails with `HttpClientCanceledError`. Without it the request
   * takes the signal of the call it is made in (`callSignal` of `@leyyo/core`, the handler's
   * `ctx.signal`), so it stops when the caller went away or the call's `@Timeout` passed
   * (http-324).
   */
  readonly signal?: AbortSignal;
  readonly durationThreshold?: DurationThreshold;
  /**
   * Sends the `Authorization` header (token or Basic credentials) for this request; the client's
   * setting by default.
   */
  readonly shouldSendToken?: boolean;
  /**
   * Gives back an answer of an error status with its body instead of throwing its error, over
   * the client's `shouldReturnErrorStatus`.
   */
  readonly shouldReturnErrorStatus?: boolean;
  /**
   * How this request is tried again, over the client's `retry`; `false` sends it once. Its
   * methods must hold the request's method (`GET`, `HEAD`, `PUT`, `DELETE`, `OPTIONS` by
   * default). A request whose body is a stream is never sent again.
   */
  readonly retry?: RetryOptions | false;
}

/** Options of a request without a body. */
export type HttpBodilessOptions = Omit<HttpRequestOptions, 'body'>;

/**
 * A successful answer (status below 400); with `shouldReturnErrorStatus`, also an answer of an
 * error status.
 */
export interface HttpResponse<T = unknown> {
  readonly status: number;
  /**
   * Header names in lowercase, with `DURATION_HEADER_KEY` and `DURATION_KIND_HEADER_KEY` added.
   */
  readonly headers: Readonly<Record<string, string>>;
  /**
   * The body: parsed for JSON, a string for text, bytes otherwise; `undefined` when empty.
   */
  readonly body: T;
}

/**
 * An answer read as it comes (`HttpClient.stream`); its status is below 400, or, with
 * `shouldReturnErrorStatus`, an error status whose body (at most 64 KiB of it) comes as one chunk.
 */
export interface HttpStreamResponse {
  readonly status: number;
  /** Header names in lowercase, with the duration until the headers came. */
  readonly headers: Readonly<Record<string, string>>;
  /** The chunks of the body as they come; breaking off the loop ends the request. */
  readonly body: AsyncIterable<Uint8Array>;
}

/** What ends the work done before a request is sent. */
interface PrepareLimit {
  readonly call: { readonly method: HttpMethod; readonly url: string };
  readonly timeoutMs: number;
  readonly signal: AbortSignal | undefined;
}

/** A request ready for the provider, with what measures it. */
interface PreparedRequest {
  readonly sender: HttpClientProvider;
  readonly request: HttpClientRequest;
  readonly call: { readonly method: HttpMethod; readonly url: string };
  readonly measure: (status: string) => { durationMs: number; durationKind: DurationKind };
}

/**
 * Headers only the client writes: `Authorization` (token or Basic credentials) and the correlation
 * header, when it is on.
 */
function reservedHeaders(): string[] {
  const name = correlation.header?.toLowerCase();
  return name === undefined ? ['authorization'] : ['authorization', name];
}

const DECODER = new TextDecoder('utf-8', { fatal: true });

/**
 * The answers of error statuses by the error thrown for them, for `shouldReturnErrorStatus`: the
 * error goes through the retry and the circuit as any other, and the request gives back the
 * answer of the one that is thrown last (http-10).
 */
const errorReplies = new WeakMap<object, HttpResponse | HttpStreamResponse>();
const ENCODER = new TextEncoder();

/**
 * A value as JSON text, a `bigint` written as its decimal text: JSON has no bigint, and
 * `JSON.stringify` throws on one (the wire form of leyyo/common-mono's `docs/type-reflection.md`).
 * @see RFC 8259 6
 * @internal
 */
export function jsonOf(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    typeof item === 'bigint' ? item.toString() : item,
  );
}

/** A client config with a known `baseUrl`. */
type ResolvedConfig = HttpClientConfig & { readonly baseUrl: string };

/**
 * The config of a client with the values of its `service` filled in where the client gives none.
 * @throws {DeveloperError} `leyyo.http.client.missing-base-url`, `leyyo.util.remote.not-a-service`.
 */
function withService(config: HttpClientConfig): ResolvedConfig {
  const service = config.service === undefined ? undefined : remoteServices.get(config.service);
  const hasAuth =
    config.tokenProvider !== undefined ||
    config.basicAuth !== undefined ||
    config.signer !== undefined;
  const token = hasAuth ? undefined : service?.token;
  const name = config.name ?? service?.remote ?? service?.fqn;
  const timeoutMs = config.timeoutMs ?? service?.timeoutMs;
  const retry = config.retry ?? service?.retry;
  const circuit =
    config.circuit ??
    (service?.circuit === undefined ? undefined : { ...service.circuit, name: service.fqn });
  const baseUrl =
    config.baseUrl ??
    (config.service === undefined ? undefined : remoteServices.baseUrlOf(config.service));
  if (baseUrl === undefined) {
    throw new DeveloperError(
      'leyyo.http.client.missing-base-url',
      service === undefined
        ? 'An HttpClient needs baseUrl or a service'
        : `${service.fqn} gives no baseUrl, and neither does the client`,
      {
        ...(service === undefined ? {} : { service: service.fqn }),
        hint: 'baseUrl is the root every path of the client is added to.',
        fix: 'Give the address on the service, @RemoteService({ baseUrl: () => config.get(XConfig).baseUrl }), or on the client: new HttpClient({ baseUrl }).',
      },
    );
  }
  return {
    ...config,
    baseUrl,
    ...(name === undefined ? {} : { name }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(retry === undefined ? {} : { retry }),
    ...(circuit === undefined ? {} : { circuit }),
    ...(token === undefined ? {} : { tokenProvider: token }),
  };
}

/**
 * Calls one target service: `new HttpClient({ baseUrl, timeoutMs, tokenProvider })`, held by an
 * injectable and created once, after the config is loaded. Sends through the provider of the
 * `http-client` area (`AxiosProvider.create().attach()`), adds the correlation id and the token,
 * encodes and decodes JSON, measures the duration and turns an error status into the HTTP error
 * class of that status (or the error the service answered, when it is known here).
 */
export class HttpClient {
  readonly baseUrl: string;
  /** The name of the target in the metrics; `main` when the config gives none. */
  readonly name: string;
  /** Who the client calls: the config's `audience`, else as the config implies. */
  readonly audience: HttpAudience;
  /** Whether a 401 or 403 of the remote is passed on as it is (`shouldPassAuthErrors`). */
  readonly shouldPassAuthErrors: boolean;
  private readonly _config: ResolvedConfig;

  /**
   * Checks the options.
   * @throws {DeveloperError} `leyyo.http.client.credentials-in-base-url`,
   * `leyyo.http.client.invalid-base-url`, `leyyo.http.client.invalid-options`,
   * `leyyo.http.client.reserved-header`, `leyyo.http.client.conflicting-auth`, `leyyo.http.client.invalid-basic-auth`,
   * `leyyo.http.client.invalid-retry`, `leyyo.http.client.missing-base-url`,
   * `leyyo.util.remote.not-a-service`; `leyyo.core.transport.refused` for an `http://` `baseUrl`
   * off loopback without `insecure`, `leyyo.core.transport.no-reason` for one without a reason in
   * `staging` or `production`.
   */
  constructor(given: HttpClientConfig) {
    if (given.audience !== undefined && !HttpAudienceItems.includes(given.audience)) {
      throw new DeveloperError(
        'leyyo.http.client.invalid-options',
        `audience must be internal or external: ${given.audience}`,
        {
          option: 'audience',
          value: given.audience,
          hint: 'The audience says whether the target is a service of the same system (it gets the context, its errors are revived) or a third party (it gets neither).',
          fix: "Give audience: 'internal' or audience: 'external', or leave it out: internal with a service or a tokenProvider, external otherwise.",
        },
      );
    }
    const config = withService(given);
    if (/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*@/i.test(config.baseUrl)) {
      // The address is left out of the error: it holds the credentials.
      throw new DeveloperError(
        'leyyo.http.client.credentials-in-base-url',
        'baseUrl cannot hold a user or a password (user:password@host)',
        {
          name: config.name,
          hint: 'The address of a request goes into its errors, its logs and its metrics, so credentials written into baseUrl would be shown wherever a call fails.',
          fix: 'Remove user:password@ from baseUrl and pass the credentials through the client: new HttpClient({ baseUrl, basicAuth: () => config.get(XConfig).credentials }) for Basic, tokenProvider for a token, or headers for another scheme.',
        },
      );
    }
    if (!HTTP_URL_PATTERN.test(config.baseUrl)) {
      throw new DeveloperError(
        'leyyo.http.client.invalid-base-url',
        `baseUrl must be an http(s) address without a query: ${config.baseUrl}`,
        {
          baseUrl: config.baseUrl,
          hint: 'baseUrl is the root every path of the client is added to; a query or a fragment would be lost and another scheme cannot be sent.',
          fix: "Give the address of the target service from the config of the environment, http(s)://host[:port][/base-path] without ?query or #fragment:\nnew HttpClient({ name: 'orders', baseUrl: config.get(OrdersConfig).url })",
        },
      );
    }
    // Every client that leaves the machine goes over https, whatever the environment
    // (common-1660): the core decides; a plain address on loopback needs nothing.
    this._checkTransport(config);
    checkOptions(config.timeoutMs, config.durationThreshold);
    checkMaxResponseBytes(config.maxResponseBytes);
    checkStreamIdleTimeout(config.streamIdleTimeoutMs);
    checkHeaders(config.headers);
    if (config.retry !== undefined) {
      httpRetry.check(config.retry);
    }
    const authKinds = [config.tokenProvider, config.basicAuth, config.signer].filter(
      (i) => i !== undefined,
    );
    if (authKinds.length > 1) {
      throw new DeveloperError(
        'leyyo.http.client.conflicting-auth',
        'Give one of tokenProvider, basicAuth or signer; each writes the Authorization header',
        {
          baseUrl: config.baseUrl,
          hint: 'A request carries one Authorization header, so a client authenticates with a bearer token, Basic credentials or a signature, one of them.',
          fix: 'Keep one of them: new HttpClient({ baseUrl, tokenProvider: oidcClientCredentials({ ... }) }) for a token, new HttpClient({ baseUrl, basicAuth: () => credentials }) for Basic, new HttpClient({ baseUrl, signer }) for a signature; for several kinds of target, use several clients.',
        },
      );
    }
    if (config.basicAuth !== undefined && typeof config.basicAuth !== 'function') {
      basicHeader(config.basicAuth, config.baseUrl);
    }
    this.baseUrl = config.baseUrl.replace(/\/+$/, '');
    this.name = config.name ?? 'main';
    this.audience =
      given.audience ??
      (given.service !== undefined || given.tokenProvider !== undefined ? 'internal' : 'external');
    this.shouldPassAuthErrors = config.shouldPassAuthErrors ?? this.audience === 'internal';
    this._config = config;
  }

  /**
   * Keeps the client in `httpClients` under its name, so packages are given it by name
   * (`httpClients.get('panel')`); only the application attaches (`prv.6.5`).
   * @throws {DeveloperError} `leyyo.http.client.name-taken`,
   * `leyyo.core.pool.attach-from-package`, `leyyo.core.pool.attach-in-construction`.
   */
  attach(): this {
    attachGuard.check({ kind: 'HTTP client', name: this.name, owner: '@leyyo/http' });
    httpClients.add(this);
    return this;
  }

  /**
   * The time limit of a request in milliseconds: its own `timeoutMs`, else the client's, else the
   * provider's, else `HTTP_CLIENT_TIMEOUT_MS`; `undefined` when none gives it, and such a request
   * is `leyyo.http.client.missing-timeout`.
   * @throws {DeveloperError} `leyyo.core.provider.missing` without a provider.
   */
  timeoutOf(timeoutMs?: number): number | undefined {
    return (
      timeoutMs ??
      this._config.timeoutMs ??
      provider.get(HttpClientProvider).timeoutMs ??
      this._env()?.timeoutMs
    );
  }

  /** `GET` of `path`, below `baseUrl`. */
  get<T = unknown>(path: string, options?: HttpBodilessOptions): Promise<HttpResponse<T>> {
    return this.request<T>('GET', path, options);
  }

  /** `HEAD` of `path`; the body is `undefined`. */
  head(path: string, options?: HttpBodilessOptions): Promise<HttpResponse<undefined>> {
    return this.request<undefined>('HEAD', path, options);
  }

  /** `DELETE` of `path`. */
  delete<T = unknown>(path: string, options?: HttpBodilessOptions): Promise<HttpResponse<T>> {
    return this.request<T>('DELETE', path, options);
  }

  /** `POST` of `body` to `path`. */
  post<T = unknown>(
    path: string,
    body?: unknown,
    options?: HttpBodilessOptions,
  ): Promise<HttpResponse<T>> {
    return this.request<T>('POST', path, { ...options, body });
  }

  /** `PUT` of `body` to `path`. */
  put<T = unknown>(
    path: string,
    body?: unknown,
    options?: HttpBodilessOptions,
  ): Promise<HttpResponse<T>> {
    return this.request<T>('PUT', path, { ...options, body });
  }

  /** `PATCH` of `body` to `path`. */
  patch<T = unknown>(
    path: string,
    body?: unknown,
    options?: HttpBodilessOptions,
  ): Promise<HttpResponse<T>> {
    return this.request<T>('PATCH', path, { ...options, body });
  }

  /**
   * Sends a request and gives back the answer of a status below 400; tries it again as `retry`
   * of the request or the client says, the error of the last try thrown. `timeoutMs` limits each
   * try as a whole, the headers and the body, whatever the provider.
   * @throws {HttpError} the class of an error status (`NotFoundError`, ...), or the error the
   * service answered when its class is known here.
   * @throws {HttpClientTimeoutError} the server did not answer in time.
   * @throws {HttpClientNetworkError} the server could not be reached.
   * @throws {HttpClientCanceledError} the signal canceled the request.
   * @throws {HttpClientBodyError} the answer cannot be read.
   * @throws {HttpClientResponseTooLargeError} the answer is longer than `maxResponseBytes`.
   * @throws {HttpClientUpstreamError} the remote answered 401 or 403 and the client does not pass
   * them on (`shouldPassAuthErrors`).
   * @throws {HttpClientRequestInvalidError} the library refused to build the request.
   * @throws {BadRequestError} a path that would leave `baseUrl` (a `.` or `..` segment, also
   * percent-encoded; a raw `?` or `#`), or a header name or value that cannot be sent; nothing is
   * sent, it is never tried again and never counts toward the circuit.
   * @throws {DeveloperError} `leyyo.http.client.absolute-path`, `leyyo.http.client.reserved-header`,
   * `leyyo.http.client.missing-timeout`, `leyyo.http.client.invalid-basic-auth`,
   * `leyyo.http.client.invalid-retry`, `leyyo.http.client.unsafe-retry`,
   * `leyyo.core.provider.missing` without a provider.
   */
  request<T = unknown>(
    method: HttpMethod,
    path: string,
    options: HttpRequestOptions = {},
  ): Promise<HttpResponse<T>> {
    const given = this._withCallSignal(options);
    return this._returned(
      given,
      this._retried(method, path, given, () => this._requestOnce<T>(method, path, given)),
    );
  }

  /**
   * Sends a request and gives back the answer of a status below 400 once its headers came, its
   * body as it comes (server-sent events, a large download): `timeoutMs` is the time until the
   * headers, `streamIdleTimeoutMs` the longest wait for each next chunk. The duration in the
   * headers and the metrics is the time until them. An error status is read whole and thrown like
   * `request` does. A retry tries again only until the headers came, never while reading.
   * @throws {HttpError} the class of an error status, or the error the service answered.
   * @throws {HttpClientTimeoutError} the headers did not come in time; while reading, no chunk
   * came within `streamIdleTimeoutMs`.
   * @throws {HttpClientNetworkError} the server could not be reached; also while reading.
   * @throws {HttpClientCanceledError} the signal canceled the request; also while reading.
   * @throws {DeveloperError} the developer errors of `request`.
   */
  stream(
    method: HttpMethod,
    path: string,
    options: HttpRequestOptions = {},
  ): Promise<HttpStreamResponse> {
    const given = this._withCallSignal(options);
    return this._returned(
      given,
      this._retried(method, path, given, () => this._streamOnce(method, path, given)),
    );
  }

  /**
   * The answer of a request; with `shouldReturnErrorStatus`, the answer of an error status that
   * its error was thrown with (http-10).
   */
  private async _returned<R>(options: HttpRequestOptions, answer: Promise<R>): Promise<R> {
    if (!(options.shouldReturnErrorStatus ?? this._config.shouldReturnErrorStatus ?? false)) {
      return answer;
    }
    try {
      return await answer;
    } catch (e) {
      const reply = typeof e === 'object' && e !== null ? errorReplies.get(e) : undefined;
      if (reply === undefined) {
        throw e;
      }
      return reply as R;
    }
  }

  /**
   * Whether a failed try ran out of time rather than being canceled: its own deadline aborted and
   * the caller did not cancel, or the signal it was given aborted because the call's deadline
   * passed (`CallDeadlineError`, which fires at the instant the cut `timeoutMs` does). A cancel
   * of the call's deadline is a 504 as before http-324, never a cancel (vs-nestjs, nvl-t548).
   */
  private _isTimeUp(e: unknown, deadline: AbortSignal, given: AbortSignal | undefined): boolean {
    if (e instanceof HttpClientTimeoutError) {
      return false;
    }
    const isDeadlineCancel = given?.aborted === true && given.reason instanceof CallDeadlineError;
    return isDeadlineCancel || (deadline.aborted && given?.aborted !== true);
  }

  /** The options with the signal of the active call when they give none (http-324). */
  private _withCallSignal(options: HttpRequestOptions): HttpRequestOptions {
    if (options.signal !== undefined) {
      return options;
    }
    const signal = callSignal.signal;
    return signal === undefined ? options : { ...options, signal };
  }

  /** One try of `request`. */
  private async _requestOnce<T>(
    method: HttpMethod,
    path: string,
    options: HttpRequestOptions,
  ): Promise<HttpResponse<T>> {
    const prepared = await this._prepare(method, path, options);
    const { sender, call, measure } = prepared;
    const { timeoutMs } = prepared.request;
    // One deadline for the headers and the body, whatever the library limits by its own timeout
    // (axios: the idle socket, ky: the headers only). The provider is asked to stop at it, and the
    // try ends then even if it does not.
    const deadline = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        deadline.abort();
        reject(new HttpClientTimeoutError(callParams.of({ ...call, timeoutMs })));
      }, timeoutMs);
    });
    const request: HttpClientRequest = {
      ...prepared.request,
      signal:
        options.signal === undefined
          ? deadline.signal
          : AbortSignal.any([options.signal, deadline.signal]),
    };
    let reply: HttpClientReply;
    try {
      reply = await Promise.race([sender.send(request), late]);
      // A provider that reads the body whole without the limit (of another package) is held to it
      // here; the providers of Leyyo stop reading at the limit.
      if (reply.body.byteLength > (request.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES)) {
        throw new HttpClientResponseTooLargeError(
          callParams.of({ ...call, limitBytes: request.maxResponseBytes }),
        );
      }
    } catch (e) {
      // The provider saw the deadline as a cancel; it is the time limit unless the caller canceled.
      const error = this._isTimeUp(e, deadline.signal, options.signal)
        ? HttpClientTimeoutError.from(e, callParams.of({ ...call, timeoutMs }))
        : e;
      throw failure(error, { ...call, timeoutMs, ...measure('error') });
    } finally {
      clearTimeout(timer);
    }
    const duration = measure(String(reply.status));
    const headers = {
      ...reply.headers,
      [DURATION_HEADER_KEY]: String(duration.durationMs),
      [DURATION_KIND_HEADER_KEY]: duration.durationKind,
    };
    const params = { ...call, status: reply.status, ...duration };
    if (reply.status >= 400) {
      this._noteRefusal(reply.status, request);
      const error = httpRetry.mark(statusError(this, reply, params), reply.headers);
      if (options.shouldReturnErrorStatus ?? this._config.shouldReturnErrorStatus ?? false) {
        // A body that cannot be decoded is given as its bytes: the caller reads the answer.
        let body: unknown;
        try {
          body = decodeBody(method, reply, params);
        } catch {
          body = reply.body;
        }
        errorReplies.set(error, { status: reply.status, headers, body });
      }
      throw error;
    }
    return { status: reply.status, headers, body: decodeBody(method, reply, params) as T };
  }

  /** One try of `stream`. */
  private async _streamOnce(
    method: HttpMethod,
    path: string,
    options: HttpRequestOptions,
  ): Promise<HttpStreamResponse> {
    const prepared = await this._prepare(method, path, options);
    const { sender, call, measure } = prepared;
    const idleMs =
      options.streamIdleTimeoutMs ??
      this._config.streamIdleTimeoutMs ??
      sender.streamIdleTimeoutMs ??
      this._env()?.streamIdleTimeoutMs ??
      DEFAULT_STREAM_IDLE_TIMEOUT_MS;
    // Ends the request when the headers or the body of an error status take too long, the body of
    // an error status is too large, or the body is dropped unread.
    const ended = new AbortController();
    const request: HttpClientRequest = {
      ...prepared.request,
      signal:
        options.signal === undefined
          ? ended.signal
          : AbortSignal.any([options.signal, ended.signal]),
    };
    const { timeoutMs } = request;
    // The time until the headers is held here too, whatever the provider does before it sends (a
    // library that reads an upload stream whole first): the request ends at it, and an answer
    // that comes after it is closed unread.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new AbortController();
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        deadline.abort();
        reject(new HttpClientTimeoutError(callParams.of({ ...call, timeoutMs })));
        ended.abort();
      }, timeoutMs);
    });
    const pending = sender.stream(request);
    let reply: Awaited<ReturnType<HttpClientProvider['stream']>>;
    try {
      reply = await Promise.race([pending, late]);
    } catch (e) {
      const isLate = deadline.signal.aborted;
      if (isLate) {
        pending.then(
          (r) => {
            closeBody(r.body);
          },
          () => undefined,
        );
      }
      const error = this._isTimeUp(e, deadline.signal, options.signal)
        ? HttpClientTimeoutError.from(e, callParams.of({ ...call, timeoutMs }))
        : e;
      throw failure(error, { ...call, timeoutMs, ...measure('error') });
    } finally {
      clearTimeout(timer);
    }
    const duration = measure(String(reply.status));
    if (reply.status >= 400) {
      this._noteRefusal(reply.status, request);
      const body = await errorBodyOf(reply.body, request.timeoutMs, () => {
        ended.abort();
      });
      const error = httpRetry.mark(
        statusError(this, { ...reply, body }, { ...call, status: reply.status, ...duration }),
        reply.headers,
      );
      if (options.shouldReturnErrorStatus ?? this._config.shouldReturnErrorStatus ?? false) {
        errorReplies.set(error, {
          status: reply.status,
          headers: {
            ...reply.headers,
            [DURATION_HEADER_KEY]: String(duration.durationMs),
            [DURATION_KIND_HEADER_KEY]: duration.durationKind,
          },
          body: chunkReader.once(body),
        } satisfies HttpStreamResponse);
      }
      throw error;
    }
    const body = idleLimited(
      reply.body,
      idleMs,
      call,
      () => {
        ended.abort();
      },
      () => {
        droppedStreams.settle(body, ended);
      },
    );
    // A body dropped before its end (never read, or left in the middle) ends its request once it
    // is collected; the connection is never held by an answer nobody reads.
    droppedStreams.watch(body, ended);
    return {
      status: reply.status,
      headers: {
        ...reply.headers,
        [DURATION_HEADER_KEY]: String(duration.durationMs),
        [DURATION_KIND_HEADER_KEY]: duration.durationKind,
      },
      body,
    };
  }

  /**
   * Runs the tries of a request as its retry says: the request's, else the client's for the
   * methods it names; once without one, or with a body that is a stream.
   * @throws {DeveloperError} `leyyo.http.client.invalid-retry`, `leyyo.http.client.unsafe-retry`.
   */
  private async _retried<R>(
    method: HttpMethod,
    path: string,
    options: HttpRequestOptions,
    attempt: () => Promise<R>,
  ): Promise<R> {
    const own = options.retry;
    if (own !== undefined && own !== false) {
      httpRetry.check(own);
      if (!httpRetry.allows(own, method)) {
        throw new DeveloperError(
          'leyyo.http.client.unsafe-retry',
          `A retry of a ${method} may change something twice; name it in methods`,
          {
            baseUrl: this.baseUrl,
            method,
            hint: `A ${method} is not idempotent: when a request timed out it may have been done already, and a retry would do it again.`,
            fix: `Leave retry out of the ${method}, or, when the service makes it safe (an idempotency key), name the method: { retry: { times: 2, methods: ['${method}'] } }.`,
          },
        );
      }
    }
    // A path or a header the request cannot carry is refused before the circuit and the retry: it
    // is the caller's mistake, never a failure of the target.
    this._target(path);
    checkHeaderFields({ ...this._config.headers, ...options.headers }, method, this.baseUrl);
    const retry = own ?? this._config.retry;
    const body = options.body;
    const isStream = typeof body === 'object' && body !== null && Symbol.asyncIterator in body;
    const guarded = this._circuitOf();
    const once = guarded === undefined ? attempt : () => guarded.run(attempt);
    if (retry === undefined || retry === false || isStream || !httpRetry.allows(retry, method)) {
      return once();
    }
    return httpRetry.run(
      retry,
      { method, url: () => this._target(path), signal: options.signal },
      once,
    );
  }

  /** The client's circuit, when it has one; failures are what a retry would try again. */
  private _circuitOf(): Circuit | undefined {
    const options = this._config.circuit;
    if (options === undefined) {
      return undefined;
    }
    const { name, isFailure, ...rest } = options;
    return circuits.of(name ?? this.name, {
      ...rest,
      isFailure: (e) => httpRetry.isRetryable(e) && (isFailure?.(e) ?? true),
    });
  }

  /**
   * The request as the provider takes it, and what measures it.
   * @throws {DeveloperError} `leyyo.http.client.missing-timeout` and the checks of the options.
   */
  private async _prepare(
    method: HttpMethod,
    path: string,
    options: HttpRequestOptions,
  ): Promise<PreparedRequest> {
    checkOptions(options.timeoutMs, options.durationThreshold);
    checkMaxResponseBytes(options.maxResponseBytes);
    checkStreamIdleTimeout(options.streamIdleTimeoutMs);
    checkHeaders(options.headers);
    const sender = provider.get(HttpClientProvider);
    const target = this._target(path);
    const env = this._env();
    const ownTimeoutMs = this.timeoutOf(options.timeoutMs);
    if (ownTimeoutMs === undefined) {
      throw new DeveloperError(
        'leyyo.http.client.missing-timeout',
        'Give a timeoutMs to the request, the client or the provider',
        {
          baseUrl: this.baseUrl,
          hint: 'A request without a time limit can hang forever; the timeout is taken from the request, then the client, then the provider of the http-client area.',
          fix: "Give it at one of the levels:\nclient.get('/orders', { timeoutMs: 5_000 })\nnew HttpClient({ baseUrl, timeoutMs: 5_000 })\nAxiosProvider.create().client({ timeoutMs: 5_000 }) (the default of every client)\nHTTP_CLIENT_TIMEOUT_MS=5000 (the default from the environment)",
        },
      );
    }
    // The call this request is made in may have a deadline (`Request-Timeout` of its caller): the
    // request waits no longer than it, and one that passed fails before anything is sent.
    const left = callDeadline.remainingMs;
    if (left === 0) {
      const passed = callDeadline.signal?.reason as unknown;
      throw BaseErrorClass.cast(passed);
    }
    const timeoutMs = left === undefined ? ownTimeoutMs : Math.min(ownTimeoutMs, left);
    const threshold =
      options.durationThreshold ??
      this._config.durationThreshold ??
      sender.durationThreshold ??
      this._envThreshold(env);
    const limit: PrepareLimit = {
      call: { method, url: target },
      timeoutMs,
      signal: options.signal,
    };
    this._checkEnded(limit);
    const headers = await this._headers(options, limit);
    const body = await encodeBody(options.body, headers);
    const url = withQuery(target, options.query);
    await this._sign(method, url, headers, body, options, limit);
    // The headers as sent, with the context, the authorization and the signer's: a value any of
    // them gives that a library would refuse is a bad request here, the same for every provider.
    checkHeaderFields(headers, method, target);
    const startedAt = performance.now();
    return {
      sender,
      call: { method, url: target },
      request: {
        method,
        url,
        headers,
        timeoutMs,
        maxResponseBytes:
          options.maxResponseBytes ??
          this._config.maxResponseBytes ??
          sender.maxResponseBytes ??
          env?.maxResponseBytes ??
          DEFAULT_MAX_RESPONSE_BYTES,
        ...(body === undefined ? {} : { body }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        ...this._guardOf(),
      },
      measure: (status) => {
        const elapsedMs = performance.now() - startedAt;
        httpClientMetrics.requested(this.name, method, status, elapsedMs / 1000);
        const durationMs = Math.round(elapsedMs);
        return { durationMs, durationKind: kindOf(durationMs, threshold) };
      },
    };
  }

  /**
   * Reports the client to the transport policy of `@leyyo/core`. With `addressGuard` the address
   * came from a user, so a plain `http://` one off loopback is refused as the guard refuses an
   * address (`HttpClientInsecureAddressError`, 403), not as a mistake of the code.
   * @throws {HttpClientInsecureAddressError} With `addressGuard`, for `http://` off loopback.
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  private _checkTransport(config: ResolvedConfig): void {
    try {
      transportPolicy.check({
        kind: 'http',
        name: config.name ?? 'main',
        address: config.baseUrl,
        tls: /^https:/i.test(config.baseUrl) ? 'verified' : 'none',
        hasCredentials:
          config.shouldSendToken !== false &&
          (config.tokenProvider !== undefined ||
            config.basicAuth !== undefined ||
            config.signer !== undefined),
        insecure: config.insecure,
        setting: 'the baseUrl of the HttpClient (or its @RemoteService), or its insecure option',
      });
    } catch (e) {
      const isGuarded = config.addressGuard !== undefined && config.addressGuard !== false;
      if (
        isGuarded &&
        e instanceof DeveloperError &&
        e.params['$code'] === 'leyyo.core.transport.refused'
      ) {
        throw new HttpClientInsecureAddressError({ host: new URL(config.baseUrl).host });
      }
      throw e;
    }
  }

  /** The address guard of the request, when the client has one. */
  private _guardOf(): { addressGuard?: AddressGuardOptions } {
    const guard = this._config.addressGuard;
    if (guard === undefined || guard === false) {
      return {};
    }
    return { addressGuard: guard === true ? {} : guard };
  }

  /** The defaults from the environment (`HTTP_CLIENT_*`); none before the config is loaded. */
  private _env(): HttpClientDefaultConfig | undefined {
    return config.isLoaded ? config.get(HttpClientDefaultConfig) : undefined;
  }

  /** The thresholds of `HTTP_CLIENT_WARN_MS` and `HTTP_CLIENT_ERROR_MS`; none when neither is set. */
  private _envThreshold(env: HttpClientDefaultConfig | undefined): DurationThreshold | undefined {
    if (env === undefined || (env.warnMs === undefined && env.errorMs === undefined)) {
      return undefined;
    }
    return {
      ...(env.warnMs === undefined ? {} : { warnMs: env.warnMs }),
      ...(env.errorMs === undefined ? {} : { errorMs: env.errorMs }),
    };
  }

  /** `baseUrl` and the path, without the query. */
  private _target(path: string): string {
    if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith('//')) {
      throw new DeveloperError(
        'leyyo.http.client.absolute-path',
        `The path is below baseUrl, not an address of its own: ${path}`,
        {
          path,
          hint: 'An HttpClient calls one target service; its paths are added to baseUrl and no provider follows a redirect, so the token and the context never reach another host.',
          fix: "Pass the path below baseUrl, e.g. client.get('/orders/42'); for another host create a client of its own: new HttpClient({ name: 'other', baseUrl }).",
        },
      );
    }
    if (/[?#]/.test(path)) {
      // The value stays out of the params: it may come from a caller.
      throw new BadRequestError(
        'The path of a request cannot hold ? or #; give the query in query',
        {
          baseUrl: this.baseUrl,
          $sensitive: { path },
        },
      );
    }
    if (hasDotSegment(path)) {
      throw new BadRequestError('The path of a request cannot hold a . or .. segment', {
        baseUrl: this.baseUrl,
        $sensitive: { path },
      });
    }
    const target = path === '' ? this.baseUrl : `${this.baseUrl}/${path.replace(/^\/+/, '')}`;
    // What the URL parser makes of it stays below the base path, whatever the path held.
    const base = new URL(this.baseUrl).pathname.replace(/\/+$/, '');
    const resolved = new URL(target).pathname;
    if (base !== '' && resolved !== base && !resolved.startsWith(`${base}/`)) {
      throw new BadRequestError('The path of a request cannot leave baseUrl', {
        baseUrl: this.baseUrl,
        $sensitive: { path },
      });
    }
    return target;
  }

  /**
   * The headers of the client and the request, the correlation id, the propagated context (W3C
   * baggage, the time left as `Request-Timeout`, the hops as `Via`) and the authorization.
   * @see draft-thomson-hybi-http-timeout
   * @see RFC 9110 7.6.3
   */
  private async _headers(
    options: HttpRequestOptions,
    limit: PrepareLimit,
  ): Promise<Record<string, string>> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...this._config.headers,
      ...options.headers,
    };
    const isInternal = this.audience === 'internal';
    if (this._config.shouldSendCorrelationId ?? isInternal) {
      correlation.toHeaders(headers);
    }
    if (this._config.shouldPropagate ?? this._config.shouldSendCorrelationId ?? isInternal) {
      propagation.toHeaders(headers);
      // The service waits `timeoutMs` at most, so the one it calls need not work longer.
      callDeadline.toHeaders(headers, limit.timeoutMs);
      viaHeader.toHeaders(headers);
    }
    const shouldSendToken = options.shouldSendToken ?? this._config.shouldSendToken ?? true;
    if (shouldSendToken) {
      const authorization = await this._authorization(limit);
      if (authorization !== undefined) {
        headers['Authorization'] = authorization;
      }
    }
    return headers;
  }

  /**
   * Adds the headers of the client's `signer`, unless the request sends no token.
   * @throws {DeveloperError} `leyyo.http.client.reserved-header` for a signer that gives the
   * correlation header.
   */
  private async _sign(
    method: HttpMethod,
    url: string,
    headers: Record<string, string>,
    body: Uint8Array | AsyncIterable<Uint8Array> | undefined,
    options: HttpRequestOptions,
    limit: PrepareLimit,
  ): Promise<void> {
    const { signer } = this._config;
    const shouldSendToken = options.shouldSendToken ?? this._config.shouldSendToken ?? true;
    if (signer === undefined || !shouldSendToken) {
      return;
    }
    const isStreamBody = body !== undefined && !(body instanceof Uint8Array);
    const signed = await this._within(limit, () =>
      signer({
        method,
        url,
        headers: { ...headers },
        ...(body instanceof Uint8Array ? { body } : {}),
        isStreamBody,
        timeoutMs: limit.timeoutMs,
      }),
    );
    const correlationName = correlation.header?.toLowerCase();
    for (const [name, value] of Object.entries(signed)) {
      const lower = name.toLowerCase();
      if (lower === correlationName) {
        throw new DeveloperError(
          'leyyo.http.client.reserved-header',
          `${name} is written by the client (the context); a signer cannot give it`,
          {
            header: name,
            hint: 'The correlation header comes from the active context; a signer gives its signature headers and Authorization only.',
            fix: 'Leave the correlation header out of what the signer returns; sign it from request.headers when the scheme needs it.',
          },
        );
      }
      for (const existing of Object.keys(headers)) {
        if (existing.toLowerCase() === lower) {
          Reflect.deleteProperty(headers, existing);
        }
      }
      headers[name] = value;
    }
  }

  /**
   * What a function of the application gives before the request is sent (a token, credentials, a
   * signature), no later than the request's time limit and its cancel; the work itself goes on,
   * since other requests may wait for it (one token request serves them all).
   * @throws {HttpClientTimeoutError}, {HttpClientCanceledError}.
   */
  private async _within<T>(limit: PrepareLimit, work: () => T | Promise<T>): Promise<T> {
    this._checkEnded(limit);
    const given = work();
    if (!(given instanceof Promise)) {
      return given;
    }
    const { call, timeoutMs, signal } = limit;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const ended = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new HttpClientTimeoutError(callParams.of({ ...call, timeoutMs })));
      }, timeoutMs);
      onAbort = () => {
        reject(this._endedError(limit));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
    });
    try {
      return await Promise.race([given, ended]);
    } finally {
      clearTimeout(timer);
      if (onAbort !== undefined) {
        signal?.removeEventListener('abort', onAbort);
      }
    }
  }

  /** Refuses to go on with a request whose signal aborted: nothing is asked or sent for it. */
  private _checkEnded(limit: PrepareLimit): void {
    if (limit.signal?.aborted === true) {
      throw this._endedError(limit);
    }
  }

  /** The error of an aborted signal: a time limit when the deadline of the call passed. */
  private _endedError({ call, timeoutMs, signal }: PrepareLimit): BaseError {
    return signal?.reason instanceof CallDeadlineError
      ? HttpClientTimeoutError.from(signal.reason, callParams.of({ ...call, timeoutMs }))
      : new HttpClientCanceledError(callParams.of(call));
  }

  /** Tells the token caches that the service refused the token of a request (401). */
  private _noteRefusal(status: number, request: HttpClientRequest): void {
    const value = request.headers['Authorization'];
    if (status === 401 && this._config.tokenProvider !== undefined && value !== undefined) {
      const token = value.slice('Bearer '.length);
      // A driver may wrap a provider: the caches of this package hear of the token either way.
      oidcTokenCaches.refuse(token);
      if (isRefusable(this._config.tokenProvider)) {
        this._config.tokenProvider.refuse(token);
      }
    }
  }

  /** The value of `Authorization`: `Bearer` of the token or `Basic` of the credentials. */
  private async _authorization(limit: PrepareLimit): Promise<string | undefined> {
    const { tokenProvider, basicAuth } = this._config;
    if (tokenProvider !== undefined) {
      const token = await this._within(limit, () =>
        oidcTokenCaches.within(limit.timeoutMs, () =>
          isRefusable(tokenProvider)
            ? tokenProvider({ timeoutMs: limit.timeoutMs })
            : tokenProvider(),
        ),
      );
      return token === undefined || token === '' ? undefined : `Bearer ${token}`;
    }
    if (basicAuth !== undefined) {
      const credentials =
        typeof basicAuth === 'function' ? await this._within(limit, basicAuth) : basicAuth;
      return credentials === undefined ? undefined : basicHeader(credentials, this.baseUrl);
    }
    return undefined;
  }
}

/** Whether a token provider can be told of the call and of a refused token. */
function isRefusable(provide: TokenProvider): provide is RefusableTokenProvider {
  return 'refuse' in provide && typeof provide.refuse === 'function';
}

/**
 * Refuses the headers only the client writes.
 * @throws {DeveloperError} `leyyo.http.client.reserved-header`.
 */
function checkHeaders(headers: Readonly<Record<string, string>> | undefined): void {
  const reserved = reservedHeaders();
  for (const name of Object.keys(headers ?? {})) {
    if (reserved.includes(name.toLowerCase())) {
      throw new DeveloperError(
        'leyyo.http.client.reserved-header',
        `${name} is written by the client (tokenProvider, basicAuth, the context); never set it by hand`,
        {
          header: name,
          hint: `The client writes ${name} itself (the token or Basic credentials, the correlation id of the context), so a hand-written value would be lost or leak to the target.`,
          fix: 'Remove the header from headers; for authorization give tokenProvider or basicAuth to new HttpClient({ ... }), the correlation id comes from the context (shouldSendCorrelationId: false leaves it out).',
        },
      );
    }
  }
}

/** A header name: a token of RFC 9110. */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
/** A header value: tabs, visible ASCII, spaces and Latin-1 (`obs-text`); never CR, LF or NUL. */
const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]*$/;

/**
 * Refuses a header whose name is not a token or whose value holds a character no library sends
 * (CR, LF, NUL, a control character, anything past Latin-1): axios would clean it silently, the
 * others throw before sending; here it is a bad request for every provider. The value itself, and
 * a name that is not a token, stay out of the error: they may come from a caller.
 * @throws {BadRequestError} a header name or value that cannot be sent.
 * @see RFC 9110 5.1, 5.5
 */
function checkHeaderFields(
  headers: Readonly<Record<string, string>>,
  method: HttpMethod,
  url: string,
): void {
  for (const [name, value] of Object.entries(headers)) {
    if (!HEADER_NAME.test(name)) {
      throw new BadRequestError('A header name of the request is not a token', {
        method,
        url,
        $sensitive: { header: name },
      });
    }
    if (!HEADER_VALUE.test(value)) {
      throw new BadRequestError(`The value of the header ${name} cannot be sent`, {
        method,
        url,
        header: name,
      });
    }
  }
}

/**
 * Whether a path has a segment `.` or `..` once percent-decoded (`%2e%2e`, `..%2f`), split at `/`
 * and at `\\` (the URL parser reads both as a separator in an http address): the parser would
 * read it as a step up and leave `baseUrl`.
 * @see RFC 3986 5.2.4
 */
function hasDotSegment(path: string): boolean {
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    // A broken escape elsewhere in the path: the dots the URL parser reads are still found.
    decoded = path.replaceAll(/%2e/gi, '.');
  }
  return decoded.split(/[/\\]/).some((i) => i === '.' || i === '..');
}

/**
 * `Basic` and the base64 of `user:password` in UTF-8.
 * @throws {DeveloperError} `leyyo.http.client.invalid-basic-auth` for a user with a `:`.
 * @see RFC 7617
 */
function basicHeader(credentials: BasicCredentials, baseUrl: string): string {
  if (credentials.user.includes(':')) {
    throw new DeveloperError(
      'leyyo.http.client.invalid-basic-auth',
      'The user of Basic authentication cannot hold a colon',
      {
        baseUrl,
        hint: 'Basic authentication joins the user and the password with a colon (RFC 7617), so a colon in the user would split it at the wrong place.',
        fix: 'Use a user without a colon (the password may hold one); check the user in the config or the secret that basicAuth reads.',
      },
    );
  }
  const bytes = ENCODER.encode(`${credentials.user}:${credentials.password}`);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return `Basic ${btoa(binary)}`;
}

/** The value of a header, whatever the case of its name. */
function headerOf(headers: Readonly<Record<string, string>>, name: string): string | undefined {
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name);
  return key === undefined ? undefined : headers[key];
}

/** Encodes the body and sets its content type when none is given; a form always sets its own. */
async function encodeBody(
  body: unknown,
  headers: Record<string, string>,
): Promise<Uint8Array | AsyncIterable<Uint8Array> | undefined> {
  if (body === undefined) {
    return undefined;
  }
  const contentType = headerOf(headers, 'content-type');
  if (body instanceof FormData) {
    // The multipart encoding of the platform; it writes the boundary into the content type.
    const encoded = new Response(body);
    headers['Content-Type'] = encoded.headers.get('content-type') ?? 'multipart/form-data';
    return new Uint8Array(await encoded.arrayBuffer());
  }
  if (body instanceof Uint8Array) {
    if (contentType === undefined) {
      headers['Content-Type'] = 'application/octet-stream';
    }
    return body;
  }
  if (typeof body === 'string') {
    if (contentType === undefined) {
      headers['Content-Type'] = 'text/plain; charset=utf-8';
    }
    return ENCODER.encode(body);
  }
  if (typeof body === 'object' && body !== null && Symbol.asyncIterator in body) {
    // An upload as a stream (a Readable of Node.js, a ReadableStream): sent as it comes.
    if (contentType === undefined) {
      headers['Content-Type'] = 'application/octet-stream';
    }
    return body as AsyncIterable<Uint8Array>;
  }
  if (contentType === undefined) {
    headers['Content-Type'] = 'application/json';
  }
  return ENCODER.encode(jsonOf(body));
}

/** The URL with the query; lists repeat their name, empty values are left out. */
function withQuery(url: string, query: Readonly<Record<string, QueryValue>> | undefined): string {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(query ?? {})) {
    if (value === undefined || value === null) {
      continue;
    }
    for (const item of Array.isArray(value) ? value : [value]) {
      search.append(name, String(item));
    }
  }
  const text = search.toString();
  return text === '' ? url : `${url}?${text}`;
}

function kindOf(durationMs: number, threshold: DurationThreshold | undefined): DurationKind {
  if (threshold?.errorMs !== undefined && durationMs >= threshold.errorMs) {
    return 'error';
  }
  if (threshold?.warnMs !== undefined && durationMs >= threshold.warnMs) {
    return 'warn';
  }
  return 'expected';
}

/** The body as its content type says; `undefined` when empty. */
function decodeBody(method: HttpMethod, reply: HttpClientReply, params: ErrorParams): unknown {
  if (method === 'HEAD' || reply.body.byteLength === 0) {
    return undefined;
  }
  const contentType = (reply.headers['content-type'] ?? '').toLowerCase();
  const isJson = /^application\/([a-z0-9.+-]*\+)?json\b/.test(contentType);
  if (!isJson && !contentType.startsWith('text/')) {
    return reply.body;
  }
  try {
    const text = DECODER.decode(reply.body);
    return isJson ? (JSON.parse(text) as unknown) : text;
  } catch (e) {
    throw HttpClientBodyError.from(e, callParams.of(params));
  }
}

/**
 * A failure of the provider, with the duration; a library's refusal to build the request is
 * `HttpClientRequestInvalidError`, anything else it threw a network error.
 */
function failure(e: unknown, params: ErrorParams): BaseError {
  // A mistake of the setup (a provider that cannot guard addresses) stays as it is.
  if (e instanceof DeveloperError) {
    return e;
  }
  const known =
    e instanceof HttpClientAddressRefusedError ||
    e instanceof HttpClientTimeoutError ||
    e instanceof HttpClientNetworkError ||
    e instanceof HttpClientCanceledError ||
    e instanceof HttpClientRequestInvalidError ||
    e instanceof HttpClientResponseTooLargeError;
  if (!known) {
    // A library that refused to build the request (a provider of another package that does not
    // map it): a mistake on this side, never a failure of the server, so never retried.
    return isLocalFailure(e)
      ? HttpClientRequestInvalidError.from(e, callParams.of(params))
      : HttpClientNetworkError.from(e, callParams.of(params));
  }
  // The address without the query, whatever the provider put: a query may hold a secret.
  // Under `$internal`: the log has them, a caller the error is passed on to never does (http-323).
  e.params = callParams.of({
    ...params,
    ...e.params,
    url: params['url'],
    durationMs: params['durationMs'],
    durationKind: params['durationKind'],
  });
  return e;
}

/**
 * The chunks of a stream's body, each within `idleMs` of the one before (`0`: no limit). A body
 * that stays silent longer ends the request (`end`) and fails with `HttpClientTimeoutError`, so a
 * half-open connection never holds its reader; breaking off the loop ends the body. `settled` is
 * called once the loop ended, whichever way.
 * @yields {Uint8Array} Each chunk as it comes.
 */
async function* idleLimited(
  body: AsyncIterable<Uint8Array>,
  idleMs: number,
  call: { readonly method: HttpMethod; readonly url: string },
  end: () => void,
  settled: () => void,
): AsyncGenerator<Uint8Array> {
  if (idleMs === 0) {
    try {
      yield* body;
    } finally {
      settled();
    }
    return;
  }
  const iterator = body[Symbol.asyncIterator]();
  let isDone = false;
  try {
    for (;;) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const idle = new Promise<'idle'>((resolve) => {
        timer = setTimeout(() => {
          resolve('idle');
        }, idleMs);
      });
      let next: IteratorResult<Uint8Array> | 'idle';
      try {
        next = await Promise.race([iterator.next(), idle]);
      } catch (e) {
        // The body failed by itself (a broken connection): it is over.
        isDone = true;
        throw e;
      } finally {
        clearTimeout(timer);
      }
      if (next === 'idle') {
        isDone = true;
        end();
        // The read that waits ends once the request does; nothing more is read.
        void Promise.resolve(iterator.return?.()).catch(() => undefined);
        throw new HttpClientTimeoutError(callParams.of({ ...call, timeoutMs: idleMs }));
      }
      if (next.done === true) {
        isDone = true;
        return;
      }
      yield next.value;
    }
  } finally {
    settled();
    if (!isDone) {
      // The reader broke off the loop: the body ends, as a loop over it would end it.
      await iterator.return?.();
    }
  }
}

/** Ends a body nobody will read (an answer that came after its time limit); a failure is moot. */
function closeBody(body: AsyncIterable<Uint8Array>): void {
  void Promise.resolve()
    .then(() => body[Symbol.asyncIterator]().return?.())
    .catch(() => undefined);
}

/**
 * The first `MAX_ERROR_BODY_BYTES` of the body of an error status of `stream`, read within
 * `timeoutMs`: the time limit of a stream ends at the headers, so a server that sends an error
 * status and then a slow or endless body would hold the call. Past the size or the time, `end`
 * ends the request and what came is kept.
 */
async function errorBodyOf(
  body: AsyncIterable<Uint8Array>,
  timeoutMs: number,
  end: () => void,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const iterator = body[Symbol.asyncIterator]();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => {
      resolve('late');
    }, timeoutMs);
  });
  try {
    while (size < MAX_ERROR_BODY_BYTES) {
      const next = await Promise.race([iterator.next(), late]);
      if (next === 'late' || next.done === true) {
        break;
      }
      const room = MAX_ERROR_BODY_BYTES - size;
      const chunk = next.value.byteLength > room ? next.value.subarray(0, room) : next.value;
      chunks.push(chunk);
      size += chunk.byteLength;
    }
  } catch {
    // A body that breaks off keeps what came; the status tells the error.
  } finally {
    clearTimeout(timer);
    end();
    // A reader that waits for a chunk ends once the request does; nothing more is read.
    void Promise.resolve(iterator.return?.()).catch(() => undefined);
  }
  return chunkReader.join(chunks, size);
}

/** What decides how a remote's errors reach this service's caller. */
interface UpstreamPolicy {
  readonly audience: HttpAudience;
  readonly shouldPassAuthErrors: boolean;
}

/**
 * The error of an error status. A 401 or 403 the client does not pass on is
 * `HttpClientUpstreamError` (502). For an `internal` client, the error the service answered when
 * its class is known here and has that status (`EmailTakenError`, also one that is no HTTP class,
 * such as `ValidationError` with its items); otherwise, and always for an `external` client, the
 * class of the status. The body goes to `sensitive`.
 */
function statusError(
  policy: UpstreamPolicy,
  reply: HttpClientReply,
  params: ErrorParams,
): BaseError {
  let body: unknown;
  try {
    body = decodeBody('GET', reply, params);
  } catch {
    body = undefined;
  }
  if (isAuthStatus(reply.status) && !policy.shouldPassAuthErrors) {
    return new HttpClientUpstreamError(
      callParams.of({ ...params, $sensitive: { body: body ?? reply.body } }),
    );
  }
  const StatusClass = httpErrorRegistry.find(reply.status);
  if (policy.audience === 'internal' && StatusClass !== undefined && publicErrorGuard.is(body)) {
    const revived = publicErrorGuard.revive(body);
    // A class of its own with the answer's status counts as much as an HTTP class: a
    // `ValidationError` (422) keeps the paths of its items. A plain `BaseError` (a class unknown
    // here) never does.
    const isOwnClass =
      revived.constructor !== BaseErrorClass && revived.params['$status'] === reply.status;
    if (revived instanceof StatusClass || isOwnClass) {
      // Under `$internal`: the log of this service has the call's address and duration, but an
      // error passed on to this service's caller never carries them (nvl-t151, http-323).
      revived.params = callParams.of({
        ...revived.params,
        url: params['url'],
        durationMs: params['durationMs'],
        durationKind: params['durationKind'],
      });
      return revived;
    }
  }
  const ErrorClass = StatusClass ?? HttpError;
  return new ErrorClass(callParams.of({ ...params, $sensitive: { body: body ?? reply.body } }));
}

/**
 * The error of an `error` event of an event stream, a public error the remote sent. Revived only
 * for an `internal` client, and only when its class is known here with an error status (4xx or
 * 5xx); a 401 or 403 the client does not pass on, a class without such a status, and every event
 * of an `external` client are `HttpClientUpstreamError` (502), the body in `sensitive`.
 * @internal
 */
export function upstreamEventError(
  policy: UpstreamPolicy,
  body: PublicError,
  params: ErrorParams,
): BaseError {
  const hidden = (status?: number): BaseError =>
    new HttpClientUpstreamError(
      callParams.of({
        ...params,
        ...(status === undefined ? {} : { status }),
        $sensitive: { body },
      }),
    );
  if (policy.audience !== 'internal') {
    return hidden();
  }
  const revived = publicErrorGuard.revive(body);
  const status = revived.params['$status'];
  const isErrorStatus = typeof status === 'number' && status >= 400 && status <= 599;
  if (revived.constructor === BaseErrorClass || !isErrorStatus) {
    return hidden();
  }
  if (isAuthStatus(status) && !policy.shouldPassAuthErrors) {
    return hidden(status);
  }
  return revived;
}

/** Whether a status is a refusal of authentication or authorization: 401 or 403. */
function isAuthStatus(status: number): boolean {
  return status === 401 || status === 403;
}
