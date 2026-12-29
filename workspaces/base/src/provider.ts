import type { LookupFunction } from 'node:net';
import { Readable } from 'node:stream';
import {
  DeveloperError,
  durationLimits,
  logger,
  provider,
  Provider,
  ProviderSetup,
  type DurationLimits,
} from '@leyyo/core';
import { callParams } from './call-params.ts';
import { addressGuard, type AddressGuardOptions } from './address-guard.ts';
import { chunkReader } from './chunk-reader.ts';
import { HttpClientAddressRefusedError } from './errors/http-client-address-refused.error.ts';
import { HttpClientCanceledError } from './errors/http-client-canceled.error.ts';
import { HttpClientNetworkError } from './errors/http-client-network.error.ts';
import { HttpClientRequestInvalidError } from './errors/http-client-request-invalid.error.ts';
import { HttpClientResponseTooLargeError } from './errors/http-client-response-too-large.error.ts';
import { HttpClientTimeoutError } from './errors/http-client-timeout.error.ts';
import type { HttpMethod } from './http-method.ts';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('HttpClientProvider'));

/** The most bytes of an answer's body a request reads by default: 10 MiB. */
export const DEFAULT_MAX_RESPONSE_BYTES = 10 * 1024 * 1024;

/**
 * The longest wait for the next chunk of a stream's body by default: 60 seconds. The keep-alive
 * comment of an event stream of `@leyyo/server` comes every 15 seconds, so three of them may be
 * lost before a stream counts as idle; proxies and load balancers (nginx, AWS ALB) close a silent
 * connection after 60 seconds by default too.
 */
export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 60_000;

/**
 * The longest time limit a timer of Node.js keeps: 2^31 - 1 ms (about 24.8 days). A longer one
 * would fire after 1 ms, so a limit above it is refused.
 */
export const MAX_TIMER_MS = 2_147_483_647;

/** Leyyo options of the provider (`.client(...)`): defaults of every `HttpClient`. */
export interface HttpClientOptions {
  /** Timeout of a request that gives none and whose client gives none. */
  readonly timeoutMs?: number;
  /**
   * The most bytes of an answer's body a request reads, for a request whose client gives none;
   * `DEFAULT_MAX_RESPONSE_BYTES` (10 MiB) by default. A larger answer is not read on: the request
   * fails with `HttpClientResponseTooLargeError`. The body of `stream` is not limited (a large
   * download), but for an error status.
   */
  readonly maxResponseBytes?: number;
  /**
   * The longest wait for the next chunk of the body of `stream`, for a request whose client gives
   * none; `DEFAULT_STREAM_IDLE_TIMEOUT_MS` (60 seconds) by default, `0` waits without a limit.
   */
  readonly streamIdleTimeoutMs?: number;
  /** The duration limits of a request that gives none and whose client gives none. */
  readonly durationLimits?: DurationLimits;
}

/** Options a provider setup collects, by setup method. */
export interface HttpClientSetupOptions {
  readonly client?: HttpClientOptions;
}

/** The setup of an HTTP client provider: `.client(...)`, the library's own method, `.attach()`. */
export class HttpClientSetup<
  P extends HttpClientProvider,
  O extends HttpClientSetupOptions = HttpClientSetupOptions,
> extends ProviderSetup<P, O> {
  /** The options every HTTP client provider takes. */
  client(options: HttpClientOptions): this {
    return this.set('client', options);
  }
}

/** A request as `HttpClient` hands it to the provider: everything is resolved and encoded. */
export interface HttpClientRequest {
  readonly method: HttpMethod;
  /** The full URL with its query. */
  readonly url: string;
  /** Header names as given, values as strings. */
  readonly headers: Readonly<Record<string, string>>;
  /** The encoded body: bytes, or chunks sent as they come (an upload as a stream). */
  readonly body?: Uint8Array | AsyncIterable<Uint8Array>;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
  /**
   * The most bytes of the body `send` reads (`HttpClient` always gives it);
   * `DEFAULT_MAX_RESPONSE_BYTES` when not given.
   */
  readonly maxResponseBytes?: number;
  /**
   * Connects only to public addresses (`addressGuard`): for URLs a user gave. A provider that
   * cannot enforce it (`supportsAddressGuard` is `false`) refuses the request.
   */
  readonly addressGuard?: AddressGuardOptions;
}

/** What the provider got back, whatever the status. */
export interface HttpClientReply {
  readonly status: number;
  /** Header names in lowercase; repeated headers joined with `, `. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

/**
 * What the provider got back for a stream: the status and the headers once they came, the body
 * as it comes. Breaking off the loop over `body` ends the request; reading it fails with
 * `HttpClientNetworkError` when the connection breaks, `HttpClientCanceledError` when the signal
 * canceled it.
 */
export interface HttpClientStreamReply {
  readonly status: number;
  /** Header names in lowercase; repeated headers joined with `, `. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: AsyncIterable<Uint8Array>;
}

/**
 * The time limit of a stream, which runs only until the headers came, and the end of a stream
 * whose reader stopped: a provider passes `signal` to its library.
 */
export interface HttpClientStreamLimit {
  /** Aborted when the time ran out before the headers, the request's signal aborted, or `stop`. */
  readonly signal: AbortSignal;
  /** The headers came: the time limit stops. */
  readonly headersCame: () => void;
  /** The reader broke off: the request ends. */
  readonly stop: () => void;
  /**
   * The error of a failure: `HttpClientTimeoutError` when the time ran out,
   * `HttpClientCanceledError` when the request's signal aborted, else the provider's own.
   */
  readonly failure: (e: unknown, fallback: (e: unknown) => Error) => Error;
}

/** What the library said of a failure (`HttpClientProvider.failure`). */
export interface FailureKind {
  /** The library timed out. */
  readonly isTimeout: boolean;
  /** The library canceled the request; a request whose signal aborted is canceled anyway. */
  readonly isCanceled?: boolean;
}

/**
 * Sends the requests of every `HttpClient` through an HTTP library (axios, ...). One per process;
 * the clients of target services share it. `send` answers every status the server gives; it
 * throws only `HttpClientTimeoutError`, `HttpClientNetworkError`, `HttpClientCanceledError` and
 * `HttpClientResponseTooLargeError` (a body over `maxResponseBytes`, read no further), with
 * `{ method, url }` in params.
 */
export abstract class HttpClientProvider<N = unknown> extends Provider<N> {
  readonly area = 'http-client';
  readonly timeoutMs: number | undefined;
  readonly durationLimits: DurationLimits | undefined;
  readonly maxResponseBytes: number | undefined;
  readonly streamIdleTimeoutMs: number | undefined;
  /**
   * Whether the provider enforces `addressGuard` of a request: it checks the IP of the URL and
   * connects through the guard's `lookup`. A provider without it refuses a guarded request with a
   * developer error, never sends it unguarded.
   */
  readonly supportsAddressGuard: boolean = false;

  /**
   * Takes the library, the name and the options every HTTP client provider shares.
   * @throws {DeveloperError} `leyyo.http.client.invalid-options`.
   */
  protected constructor(tech: string, name: string | undefined, options: HttpClientOptions = {}) {
    super(tech, name);
    checkOptions(options.timeoutMs, options.durationLimits);
    checkMaxResponseBytes(options.maxResponseBytes);
    checkStreamIdleTimeout(options.streamIdleTimeoutMs);
    this.timeoutMs = options.timeoutMs;
    this.durationLimits = options.durationLimits;
    this.maxResponseBytes = options.maxResponseBytes;
    this.streamIdleTimeoutMs = options.streamIdleTimeoutMs;
  }

  /** Sends the request and gives back the server's answer, also for an error status. */
  abstract send(request: HttpClientRequest): Promise<HttpClientReply>;

  /**
   * Closes what the provider opened itself (an agent and its keep-alive connections) at the
   * shutdown of the application; `HttpClientHost` calls it, after the drain. Nothing by default:
   * an agent the application gave the setup is the application's to close.
   */
  close(): Promise<void> {
    return Promise.resolve();
  }

  /**
   * Sends the request and gives back the answer once its headers came, its body as it comes (a
   * stream of server-sent events); `timeoutMs` is the time until the headers, not of the whole
   * body. By default the body is read whole first (`send`); the providers of a library that can
   * stream override it.
   */
  async stream(request: HttpClientRequest): Promise<HttpClientStreamReply> {
    const reply = await this.send(request);
    return { ...reply, body: this._once(reply.body) };
  }

  /** The time limit of a stream request, until its headers came. */
  protected streamLimit(request: HttpClientRequest): HttpClientStreamLimit {
    const limit = new AbortController();
    const stopped = new AbortController();
    const timer = setTimeout(() => {
      limit.abort();
    }, request.timeoutMs);
    const params = { method: request.method, url: request.url.split('?')[0] };
    return {
      signal: AbortSignal.any([
        limit.signal,
        stopped.signal,
        ...(request.signal === undefined ? [] : [request.signal]),
      ]),
      headersCame: () => {
        clearTimeout(timer);
      },
      stop: () => {
        clearTimeout(timer);
        stopped.abort();
      },
      failure: (e, fallback) => {
        clearTimeout(timer);
        if (e instanceof HttpClientTimeoutError || e instanceof HttpClientCanceledError) {
          return e;
        }
        if (request.signal?.aborted === true) {
          return HttpClientCanceledError.from(e, callParams.of(params));
        }
        if (limit.signal.aborted) {
          return HttpClientTimeoutError.from(
            e,
            callParams.of({ ...params, timeoutMs: request.timeoutMs }),
          );
        }
        return fallback(e);
      },
    };
  }

  /**
   * The `lookup` a guarded request connects through, after the IP of its URL was checked;
   * `undefined` for a request without `addressGuard`. Call it before the request is sent, outside
   * the `try` whose errors go to `failure`.
   * @throws {HttpClientAddressRefusedError} When the URL's IP is not public.
   * @throws {DeveloperError} `leyyo.http.client.address-guard-unsupported`.
   */
  protected guardOf(request: HttpClientRequest): LookupFunction | undefined {
    const options = request.addressGuard;
    if (options === undefined) {
      return undefined;
    }
    if (!this.supportsAddressGuard) {
      throw new DeveloperError(
        'leyyo.http.client.address-guard-unsupported',
        `The ${this.tech} provider cannot guard the addresses of a request`,
        {
          tech: this.tech,
          hint: 'A client with addressGuard must connect only to public addresses; this library gives Leyyo no way to check the address a host name resolves to, so the request is not sent.',
          fix: 'Use a provider that guards addresses (node, undici, axios, got, superagent) for the clients with addressGuard.',
        },
      );
    }
    addressGuard.checkUrl(request.url, options);
    return addressGuard.lookupOf(options);
  }

  /**
   * The request with its body as bytes, read whole when it is a stream: for a library that sends
   * no stream.
   */
  protected async wholeBody(
    request: HttpClientRequest,
  ): Promise<HttpClientRequest & { readonly body?: Uint8Array }> {
    const { body, ...rest } = request;
    if (body === undefined) {
      return rest;
    }
    if (body instanceof Uint8Array) {
      return { ...rest, body };
    }
    const whole = await chunkReader.readAll(body);
    return { ...rest, body: whole };
  }

  /**
   * Reads a library's body whole, at most `maxResponseBytes` of the request: a body whose
   * `Content-Length` says more fails before it is read (never the answer of a `HEAD`, which has
   * none), one that turns out longer fails at the
   * chunk that passes the limit. Then `cancel` ends the body (the connection is not read on) and
   * the read fails with `HttpClientResponseTooLargeError`; breaking off the loop ends an async
   * iterator (a `ReadableStream`, a `Readable`) by itself.
   * @throws {HttpClientResponseTooLargeError} When the body is longer than the limit.
   */
  protected async readLimited(
    source: AsyncIterable<unknown> | Iterable<unknown> | null | undefined,
    request: HttpClientRequest,
    headers: Readonly<Record<string, string>>,
    cancel?: () => void,
  ): Promise<Uint8Array> {
    const limit = request.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    const tooLarge = (): HttpClientResponseTooLargeError => {
      cancel?.();
      return new HttpClientResponseTooLargeError({
        method: request.method,
        url: request.url.split('?')[0],
        limitBytes: limit,
      });
    };
    // The Content-Length of a HEAD answer is that of the GET answer, with no body (RFC 9110 9.3.2).
    const length = request.method === 'HEAD' ? NaN : Number(headers['content-length']);
    if (Number.isFinite(length) && length > limit) {
      throw tooLarge();
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of source ?? []) {
      const bytes = chunk instanceof Uint8Array ? chunk : new TextEncoder().encode(String(chunk));
      size += bytes.byteLength;
      if (size > limit) {
        throw tooLarge();
      }
      chunks.push(bytes);
    }
    return chunkReader.join(chunks, size);
  }

  /**
   * The chunks of a library's body as bytes: an error while reading is `failure(e)`, and a loop
   * broken off before the end calls `stop` (the request ends).
   *
   * The body of a `fetch` is taken at once, not at the first read: Node.js cancels a body nobody
   * holds a reader of when its `Response` is collected, and one read later would end cleanly with
   * its chunks lost (http-t397).
   */
  protected bodyOf(
    source: AsyncIterable<unknown> | Iterable<unknown>,
    failure: (e: unknown) => Error,
    stop: () => void,
  ): AsyncGenerator<Uint8Array> {
    if (!(source instanceof ReadableStream)) {
      return this._chunksOf(source, failure, stop);
    }
    const reader = source[Symbol.asyncIterator]();
    return this._chunksOf({ [Symbol.asyncIterator]: () => reader }, failure, stop);
  }

  /**
   * The chunks of `bodyOf`.
   * @yields {Uint8Array} Each chunk as it comes.
   */
  private async *_chunksOf(
    source: AsyncIterable<unknown> | Iterable<unknown>,
    failure: (e: unknown) => Error,
    stop: () => void,
  ): AsyncGenerator<Uint8Array> {
    let isDone = false;
    try {
      for await (const chunk of source) {
        yield chunk instanceof Uint8Array ? chunk : new TextEncoder().encode(String(chunk));
      }
      isDone = true;
    } catch (e) {
      isDone = true;
      throw failure(e);
    } finally {
      if (!isDone) {
        stop();
      }
    }
  }

  /**
   * The library's options without those every request of `HttpClient` sets itself (`leyyoKeys`);
   * the ones given are left out, and a warning names them.
   */
  protected ownOptions<T extends object>(given: T | undefined, leyyoKeys: readonly string[]): T {
    const options = given ?? ({} as T);
    const ignored = leyyoKeys.filter((key) => Object.hasOwn(options, key));
    if (ignored.length === 0) {
      return options;
    }
    log.warn(`${this.tech} options are set by the http client; ignored`, {
      tech: this.tech,
      options: ignored,
    });
    return Object.fromEntries(
      Object.entries(options).filter(([key]) => !ignored.includes(key)),
    ) as T;
  }

  /**
   * The error of a failed request, with `{ method, url }` (without the query) in params:
   * `HttpClientCanceledError` when the request's signal aborted (or the library says so),
   * `HttpClientTimeoutError` when the library timed out, `HttpClientRequestInvalidError` when it
   * refused to build the request (`isLocalFailure`), else `HttpClientNetworkError`. An error of
   * these, or `HttpClientResponseTooLargeError`, stays as it is.
   */
  protected failure(e: unknown, request: HttpClientRequest, kind: FailureKind): Error {
    if (
      e instanceof HttpClientCanceledError ||
      e instanceof HttpClientTimeoutError ||
      e instanceof HttpClientNetworkError ||
      e instanceof HttpClientRequestInvalidError ||
      e instanceof HttpClientResponseTooLargeError
    ) {
      return e;
    }
    const refused = this._refusalIn(e);
    if (refused !== undefined) {
      return refused;
    }
    const params = { method: request.method, url: request.url.split('?')[0] };
    if (kind.isCanceled === true || request.signal?.aborted === true) {
      return HttpClientCanceledError.from(e, callParams.of(params));
    }
    if (kind.isTimeout) {
      return HttpClientTimeoutError.from(
        e,
        callParams.of({ ...params, timeoutMs: request.timeoutMs }),
      );
    }
    if (isLocalFailure(e)) {
      return HttpClientRequestInvalidError.from(e, callParams.of(params));
    }
    return HttpClientNetworkError.from(e, callParams.of(params));
  }

  /**
   * The headers of a library's answer as `HttpClientReply` gives them: names in lowercase,
   * repeated values joined with `, `, missing ones left out.
   */
  protected headersOf(source: Headers | object): Record<string, string> {
    const entries: Iterable<[string, unknown]> =
      source instanceof Headers ? source.entries() : Object.entries(source);
    const headers: Record<string, string> = {};
    for (const [name, value] of entries) {
      if (value === undefined || value === null) {
        continue;
      }
      const values: unknown[] = Array.isArray(value) ? value : [value];
      headers[name.toLowerCase()] = values.map((v) => this._headerText(v)).join(', ');
    }
    return headers;
  }

  /** The address guard's refusal in an error or its causes, as the libraries wrap it. */
  private _refusalIn(e: unknown): HttpClientAddressRefusedError | undefined {
    let current = e;
    for (let depth = 0; depth < 5 && current instanceof Error; depth++) {
      if (current instanceof HttpClientAddressRefusedError) {
        return current;
      }
      current = current.cause;
    }
    return undefined;
  }

  /** A header value as text: strings as they are, numbers and booleans written out. */
  private _headerText(value: unknown): string {
    if (typeof value === 'string') {
      return value;
    }
    return typeof value === 'number' || typeof value === 'boolean' ? String(value) : '';
  }

  /** The body of the request for `fetch`: bytes as they are, a stream as a `ReadableStream`, half duplex. */
  protected fetchBodyOf(request: HttpClientRequest): {
    body?: NonNullable<RequestInit['body']>;
    duplex?: 'half';
  } {
    const body = request.body;
    if (body === undefined) {
      return {};
    }
    return body instanceof Uint8Array
      ? { body }
      : { body: ReadableStream.from(body), duplex: 'half' };
  }

  /** The body of the request for a Node.js library: bytes as a `Buffer` (no copy), a stream as a `Readable`. */
  protected nodeBodyOf(request: HttpClientRequest): Buffer | Readable | undefined {
    const body = request.body;
    if (body === undefined) {
      return undefined;
    }
    return body instanceof Uint8Array
      ? Buffer.from(body.buffer, body.byteOffset, body.byteLength)
      : Readable.from(body);
  }

  /**
   * A body read whole, as one chunk.
   * @yields {Uint8Array} The body, when it has bytes.
   */
  private async *_once(body: Uint8Array): AsyncGenerator<Uint8Array> {
    if (body.length > 0) {
      yield await Promise.resolve(body);
    }
  }
}

/**
 * Checks a timeout (a positive integer) and duration limits (positive and ascending) given in code.
 * @throws {DeveloperError} `leyyo.http.client.invalid-options`, `leyyo.core.duration.invalid-limits`.
 */
export function checkOptions(
  timeoutMs: number | undefined,
  limits: DurationLimits | undefined,
): void {
  if (
    timeoutMs !== undefined &&
    (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_TIMER_MS)
  ) {
    throw new DeveloperError(
      'leyyo.http.client.invalid-options',
      'timeoutMs must be a positive integer of milliseconds',
      {
        option: 'timeoutMs',
        value: timeoutMs,
        hint: 'A timeout is whole milliseconds above zero, at most 2147483647 (the longest timer of Node.js; a longer one fires at once); 0, a negative number or a fraction cannot limit a request.',
        fix: "Give timeoutMs as a positive integer, e.g. timeoutMs: 5_000, on the request, on @Timeout of a remote, on new HttpClient({ ... }) or on the provider's .client({ ... }); leave it out to use the next level's value.",
      },
    );
  }
  if (limits !== undefined) {
    durationLimits.validate(limits);
  }
}

/**
 * Checks a `maxResponseBytes` given in code: a positive integer.
 * @throws {DeveloperError} `leyyo.http.client.invalid-options`.
 */
export function checkMaxResponseBytes(value: number | undefined): void {
  if (value !== undefined && (!Number.isSafeInteger(value) || value <= 0)) {
    throw new DeveloperError(
      'leyyo.http.client.invalid-options',
      'maxResponseBytes must be a positive integer of bytes',
      {
        option: 'maxResponseBytes',
        value,
        hint: 'maxResponseBytes is the most bytes of an answer a request reads, so a server cannot fill the memory; 0, a negative number or a fraction cannot limit it.',
        fix: "Give maxResponseBytes as a positive integer, e.g. maxResponseBytes: 50 * 1024 * 1024, on the request, on new HttpClient({ ... }) or on the provider's .client({ ... }); leave it out for 10 MiB.",
      },
    );
  }
}

/**
 * Checks a `streamIdleTimeoutMs` given in code: an integer of milliseconds, `0` for no limit.
 * @throws {DeveloperError} `leyyo.http.client.invalid-options`.
 */
export function checkStreamIdleTimeout(value: number | undefined): void {
  if (value !== undefined && (!Number.isSafeInteger(value) || value < 0 || value > MAX_TIMER_MS)) {
    throw new DeveloperError(
      'leyyo.http.client.invalid-options',
      'streamIdleTimeoutMs must be an integer of milliseconds, 0 for no limit',
      {
        option: 'streamIdleTimeoutMs',
        value,
        hint: 'streamIdleTimeoutMs is the longest wait for the next chunk of a stream, so a connection that went silent fails instead of hanging; a negative number, a fraction or more than 2147483647 (the longest timer of Node.js; a longer one fires at once) cannot limit it.',
        fix: "Give streamIdleTimeoutMs as a whole number of milliseconds, e.g. streamIdleTimeoutMs: 120_000, on the request, on new HttpClient({ ... }) or on the provider's .client({ ... }); 0 waits without a limit, leaving it out gives 60 seconds.",
      },
    );
  }
}

provider.defineArea<HttpClientProvider>({ area: 'http-client', base: HttpClientProvider });

/** The message of fetch's `TypeError` for a header it cannot take. */
const FETCH_HEADER = /header|ByteString/i;

/** The codes of a library that refused to build a request: Node.js's `ERR_INVALID_*`, undici's. */
const LOCAL_CODE = /^(ERR_INVALID_|UND_ERR_INVALID_ARG$)/;

/**
 * Whether a library refused a request before sending it, a mistake on this side that no retry
 * mends: an error (or its cause, as got wraps it) with a code of Node.js's `ERR_INVALID_*`
 * (`ERR_INVALID_CHAR`, `ERR_INVALID_HTTP_TOKEN`, `ERR_INVALID_URL`, ...) or undici's
 * `UND_ERR_INVALID_ARG`, or fetch's `TypeError` of a header it cannot take (`Headers.append:
 * ... is an invalid header value`, `Cannot convert argument to a ByteString`), which has no code
 * and no cause; its own network failure, `fetch failed`, carries the socket's error as its cause.
 * Any other error (a body source that fails, a broken socket) is not one.
 * @internal
 */
export function isLocalFailure(e: unknown): boolean {
  let current: unknown = e;
  for (let depth = 0; depth < 3 && typeof current === 'object' && current !== null; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && LOCAL_CODE.test(code)) {
      return true;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return e instanceof TypeError && e.cause === undefined && FETCH_HEADER.test(e.message);
}
