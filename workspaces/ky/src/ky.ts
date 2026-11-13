import { logger, type ErrorParams, type ProviderFactory } from '@leyyo/core';
import {
  HttpClientCanceledError,
  HttpClientNetworkError,
  HttpClientProvider,
  HttpClientSetup,
  HttpClientTimeoutError,
  type HttpClientReply,
  type HttpClientRequest,
  type HttpClientSetupOptions,
  type HttpClientStreamReply,
} from '@leyyo/http';
import ky, { TimeoutError, type KyInstance, type Options } from 'ky';

/** Options a ky setup collects. */
export interface KySetupOptions extends HttpClientSetupOptions {
  readonly ky?: Options;
}

/** The setup of `KyProvider`: `.ky(...)`, `.client(...)`, `.attach()`. */
export class KySetup extends HttpClientSetup<KyProvider, KySetupOptions> {
  /** The options of `ky.create`, passed through; Leyyo overrides `LEYYO_KY_OPTIONS`. */
  ky(options: Options): this {
    return this.set('ky', options);
  }
}

/**
 * Options of ky that every request of `HttpClient` sets itself; given to `.ky(...)`, they are
 * ignored and the start warns about them. Retries are off: `HttpClient` and `@Retry` own them.
 */
export const LEYYO_KY_OPTIONS: readonly string[] = Object.freeze([
  'prefixUrl',
  'prefix',
  'baseUrl',
  'method',
  'headers',
  'body',
  'json',
  'timeout',
  'signal',
  'retry',
  'throwHttpErrors',
]);

/**
 * Sends the requests of every `HttpClient` through ky, over the `fetch` of Node.js:
 * `KyProvider.create().ky({ redirect: 'manual' }).client({ timeoutMs: 5000 }).attach()`.
 * `native` is the ky instance.
 */
export class KyProvider extends HttpClientProvider<KyInstance> {
  readonly native: KyInstance;

  /** The setup of the ky provider. */
  static create(name?: string): KySetup {
    const factory: ProviderFactory<KyProvider, KySetupOptions> = (o, n) => new KyProvider(n, o);
    return new KySetup(name, factory);
  }

  protected constructor(name: string | undefined, options: Readonly<KySetupOptions>) {
    super('ky', name, options.client);
    const given = options.ky ?? {};
    const ignored = LEYYO_KY_OPTIONS.filter((key) => Object.hasOwn(given, key));
    if (ignored.length > 0) {
      logger
        .named('leyyo.http.ky')
        .warn('ky options are set by the http client; ignored', { options: ignored });
    }
    this.native = ky.create(
      Object.fromEntries(Object.entries(given).filter(([key]) => !ignored.includes(key))),
    );
  }

  /** Sends the request with ky; every status is an answer. */
  async send(request: HttpClientRequest): Promise<HttpClientReply> {
    try {
      const res = await this.native(request.url, {
        method: request.method,
        headers: { ...request.headers },
        timeout: request.timeoutMs,
        retry: 0,
        throwHttpErrors: false,
        ...this._bodyOf(request),
        ...(request.signal === undefined ? {} : { signal: request.signal }),
      });
      const headers: Record<string, string> = {};
      res.headers.forEach((value, key) => {
        headers[key] = value;
      });
      return { status: res.status, headers, body: new Uint8Array(await res.arrayBuffer()) };
    } catch (e) {
      throw this._failure(e, request);
    }
  }
  /**
   * Gives the answer once its headers came, its body as it comes; the time limit runs until the
   * headers.
   */
  override async stream(request: HttpClientRequest): Promise<HttpClientStreamReply> {
    const limit = this.streamLimit(request);
    const fallback = (e: unknown): Error => this._failure(e, request);
    try {
      const res = await this.native(request.url, {
        method: request.method,
        headers: { ...request.headers },
        timeout: false,
        retry: 0,
        throwHttpErrors: false,
        signal: limit.signal,
        ...this._bodyOf(request),
      });
      limit.headersCame();
      const headers: Record<string, string> = {};
      res.headers.forEach((value, key) => {
        headers[key] = value;
      });
      const body = (res.body ?? []) as AsyncIterable<Uint8Array> | Uint8Array[];
      return {
        status: res.status,
        headers,
        body: this.bodyOf(body, (e) => limit.failure(e, fallback), limit.stop),
      };
    } catch (e) {
      throw limit.failure(e, fallback);
    }
  }

  /** The error class of a failed request: canceled by the caller, timed out, or the network. */
  private _failure(e: unknown, request: HttpClientRequest): Error {
    const params: ErrorParams = { method: request.method, url: request.url.split('?')[0] };
    if (request.signal?.aborted === true) {
      return HttpClientCanceledError.from(e, params);
    }
    if (e instanceof TimeoutError) {
      return HttpClientTimeoutError.from(e, { ...params, timeoutMs: request.timeoutMs });
    }
    return HttpClientNetworkError.from(e, params);
  }

  /** The body of the request; a stream goes as a `ReadableStream`, half duplex. */
  private _bodyOf(request: HttpClientRequest): {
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
}
