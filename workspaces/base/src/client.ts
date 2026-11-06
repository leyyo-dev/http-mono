import type { BaseError } from '@leyyo/core';
import {
  correlation,
  DeveloperError,
  type ErrorParams,
  HttpError,
  httpErrorRegistry,
  propagation,
  provider,
  type PublicError,
  reviveError,
} from '@leyyo/core';
import {
  HttpClientBodyError,
  HttpClientCanceledError,
  HttpClientNetworkError,
  HttpClientTimeoutError,
} from './errors.ts';
import {
  checkOptions,
  HttpClientProvider,
  type DurationThreshold,
  type HttpClientReply,
  type HttpMethod,
} from './provider.ts';

/** Response header that carries the duration of the request in milliseconds. */
export const DURATION_HEADER_KEY = 'leyyo-duration-ms';
/** Response header that carries the kind of the duration: `expected`, `warn` or `error`. */
export const DURATION_KIND_HEADER_KEY = 'leyyo-duration-kind';

/** How a request's duration compares to its thresholds. */
export type DurationKind = 'expected' | 'warn' | 'error';

/** Gives the token of our own services; it caches and refreshes it, the client never stores it. */
export type TokenProvider = () => string | undefined | Promise<string | undefined>;

/** A value of the query; a list is written once per item, `undefined` and `null` are left out. */
export type QueryValue =
  string | number | boolean | null | undefined | readonly (string | number | boolean)[];

/** Options of an `HttpClient`, one per target service. */
export interface HttpClientConfig {
  /** The address of the target service, e.g. `http://gateway/order-service`. */
  readonly baseUrl: string;
  /** Timeout of every request of this client; the provider's by default. */
  readonly timeoutMs?: number;
  /** Headers sent with every request. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Gives the token sent as `Authorization: Bearer ...`; only for our own services. */
  readonly tokenProvider?: TokenProvider;
  /** Sends the token of `tokenProvider`; `true` by default. */
  readonly shouldSendToken?: boolean;
  /** Sends the correlation id of the active context; `true` by default. */
  readonly shouldSendCorrelationId?: boolean;
  /**
   * Sends the context fields marked `propagate` in the W3C `baggage` header, after the entries the
   * request already has. Follows `shouldSendCorrelationId` by default: turn both off for a third
   * party that must not see them.
   */
  readonly shouldPropagate?: boolean;
  /** Thresholds of every request of this client; the provider's by default. */
  readonly durationThreshold?: DurationThreshold;
}

/** Options of one request. */
export interface HttpRequestOptions {
  readonly query?: Readonly<Record<string, QueryValue>>;
  readonly headers?: Readonly<Record<string, string>>;
  /**
   * Sent as JSON; a `Uint8Array` or a string is sent as it is, a `FormData` as a multipart form.
   * A string goes as `text/plain` unless a `Content-Type` header says otherwise.
   */
  readonly body?: unknown;
  readonly timeoutMs?: number;
  /** Cancels the request; it then fails with `HttpClientCanceledError`. */
  readonly signal?: AbortSignal;
  readonly durationThreshold?: DurationThreshold;
  /** Sends the token for this request; the client's setting by default. */
  readonly shouldSendToken?: boolean;
}

/** Options of a request without a body. */
export type HttpBodilessOptions = Omit<HttpRequestOptions, 'body'>;

/** A successful answer (status below 400). */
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

/** Headers only the client writes: the token and the correlation header, when it is on. */
function reservedHeaders(): string[] {
  const name = correlation.header?.toLowerCase();
  return name === undefined ? ['authorization'] : ['authorization', name];
}

const DECODER = new TextDecoder('utf-8', { fatal: true });
const ENCODER = new TextEncoder();

/**
 * Calls one target service: `new HttpClient({ baseUrl, timeoutMs, tokenProvider })`, held by an
 * injectable and created once, after the config is loaded. Sends through the provider of the
 * `http-client` area (`AxiosProvider.create().attach()`), adds the correlation id and the token,
 * encodes and decodes JSON, measures the duration and turns an error status into the HTTP error
 * class of that status (or the error the service answered, when it is known here).
 */
export class HttpClient {
  readonly baseUrl: string;
  private readonly _config: HttpClientConfig;

  /**
   * Checks the options.
   * @throws {DeveloperError} `leyyo.http.client.invalid-base-url`,
   * `leyyo.http.client.invalid-options`, `leyyo.http.client.reserved-header`.
   */
  constructor(config: HttpClientConfig) {
    if (!/^https?:\/\/[^/?#]+(\/[^?#]*)?$/.test(config.baseUrl)) {
      throw new DeveloperError(
        'leyyo.http.client.invalid-base-url',
        `baseUrl must be an http(s) address without a query: ${config.baseUrl}`,
        { baseUrl: config.baseUrl },
      );
    }
    checkOptions(config.timeoutMs, config.durationThreshold);
    checkHeaders(config.headers);
    this.baseUrl = config.baseUrl.replace(/\/+$/, '');
    this._config = config;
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
   * Sends a request and gives back the answer of a status below 400.
   * @throws {HttpError} the class of an error status (`NotFoundError`, ...), or the error the
   * service answered when its class is known here.
   * @throws {HttpClientTimeoutError} the server did not answer in time.
   * @throws {HttpClientNetworkError} the server could not be reached.
   * @throws {HttpClientCanceledError} the signal canceled the request.
   * @throws {HttpClientBodyError} the answer cannot be read.
   * @throws {DeveloperError} `leyyo.http.client.absolute-path`, `leyyo.http.client.reserved-header`,
   * `leyyo.http.client.missing-timeout`, `leyyo.core.provider.missing` without a provider.
   */
  async request<T = unknown>(
    method: HttpMethod,
    path: string,
    options: HttpRequestOptions = {},
  ): Promise<HttpResponse<T>> {
    checkOptions(options.timeoutMs, options.durationThreshold);
    checkHeaders(options.headers);
    const sender = provider.get(HttpClientProvider);
    const target = this._target(path);
    const timeoutMs = options.timeoutMs ?? this._config.timeoutMs ?? sender.timeoutMs;
    if (timeoutMs === undefined) {
      throw new DeveloperError(
        'leyyo.http.client.missing-timeout',
        'Give a timeoutMs to the request, the client or the provider',
        { baseUrl: this.baseUrl },
      );
    }
    const threshold =
      options.durationThreshold ?? this._config.durationThreshold ?? sender.durationThreshold;
    const headers = await this._headers(options);
    const body = await encodeBody(options.body, headers);
    const call = { method, url: target };
    const startedAt = performance.now();
    const measure = (): { durationMs: number; durationKind: DurationKind } => {
      const durationMs = Math.round(performance.now() - startedAt);
      return { durationMs, durationKind: kindOf(durationMs, threshold) };
    };
    let reply: HttpClientReply;
    try {
      reply = await sender.send({
        method,
        url: withQuery(target, options.query),
        headers,
        timeoutMs,
        ...(body === undefined ? {} : { body }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
    } catch (e) {
      throw failure(e, { ...call, timeoutMs, ...measure() });
    }
    const duration = measure();
    if (reply.status >= 400) {
      throw statusError(reply, { ...call, status: reply.status, ...duration });
    }
    return {
      status: reply.status,
      headers: {
        ...reply.headers,
        [DURATION_HEADER_KEY]: String(duration.durationMs),
        [DURATION_KIND_HEADER_KEY]: duration.durationKind,
      },
      body: decodeBody(method, reply, { ...call, status: reply.status, ...duration }) as T,
    };
  }

  /** `baseUrl` and the path, without the query. */
  private _target(path: string): string {
    if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith('//')) {
      throw new DeveloperError(
        'leyyo.http.client.absolute-path',
        `The path is below baseUrl, not an address of its own: ${path}`,
        { path },
      );
    }
    return path === '' ? this.baseUrl : `${this.baseUrl}/${path.replace(/^\/+/, '')}`;
  }

  /** The headers of the client and the request, the correlation id and the token. */
  private async _headers(options: HttpRequestOptions): Promise<Record<string, string>> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...this._config.headers,
      ...options.headers,
    };
    if (this._config.shouldSendCorrelationId !== false) {
      correlation.toHeaders(headers);
    }
    if (this._config.shouldPropagate ?? this._config.shouldSendCorrelationId ?? true) {
      propagation.toHeaders(headers);
    }
    const shouldSendToken = options.shouldSendToken ?? this._config.shouldSendToken ?? true;
    if (shouldSendToken && this._config.tokenProvider !== undefined) {
      const token = await this._config.tokenProvider();
      if (token !== undefined && token !== '') {
        headers['Authorization'] = `Bearer ${token}`;
      }
    }
    return headers;
  }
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
        `${name} is written by the client (tokenProvider, the context); never set it by hand`,
        { header: name },
      );
    }
  }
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
): Promise<Uint8Array | undefined> {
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
  if (contentType === undefined) {
    headers['Content-Type'] = 'application/json';
  }
  return ENCODER.encode(JSON.stringify(body));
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
    throw HttpClientBodyError.from(e, params);
  }
}

/** A failure of the provider, with the duration; anything else it threw is a network error. */
function failure(e: unknown, params: ErrorParams): BaseError {
  const known =
    e instanceof HttpClientTimeoutError ||
    e instanceof HttpClientNetworkError ||
    e instanceof HttpClientCanceledError;
  if (!known) {
    return HttpClientNetworkError.from(e, params);
  }
  e.params = {
    ...params,
    ...e.params,
    durationMs: params['durationMs'],
    durationKind: params['durationKind'],
  };
  return e;
}

function isPublicError(value: unknown): value is PublicError {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { name, message, params } = value as Record<string, unknown>;
  return (
    typeof name === 'string' &&
    typeof message === 'string' &&
    typeof params === 'object' &&
    params !== null
  );
}

/**
 * The error of an error status: the error the service answered when its class is known here and
 * has that status (`EmailTakenError`), otherwise the class of the status. The body goes to
 * `sensitive`.
 */
function statusError(reply: HttpClientReply, params: ErrorParams): HttpError {
  let body: unknown;
  try {
    body = decodeBody('GET', reply, params);
  } catch {
    body = undefined;
  }
  const StatusClass = httpErrorRegistry.find(reply.status);
  if (StatusClass !== undefined && isPublicError(body)) {
    const revived = reviveError(body);
    if (revived instanceof StatusClass) {
      revived.params = {
        ...revived.params,
        durationMs: params['durationMs'],
        durationKind: params['durationKind'],
      };
      return revived;
    }
  }
  const ErrorClass = StatusClass ?? HttpError;
  return new ErrorClass({ ...params, $sensitive: { body: body ?? reply.body } });
}
