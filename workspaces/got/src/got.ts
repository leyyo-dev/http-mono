import { Readable } from 'node:stream';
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
import got, { AbortError, TimeoutError, type ExtendOptions, type Got } from 'got';

/** Options a got setup collects. */
export interface GotSetupOptions extends HttpClientSetupOptions {
  readonly got?: ExtendOptions;
}

/** The setup of `GotProvider`: `.got(...)`, `.client(...)`, `.attach()`. */
export class GotSetup extends HttpClientSetup<GotProvider, GotSetupOptions> {
  /** The options of `got.extend`, passed through; Leyyo overrides `LEYYO_GOT_OPTIONS`. */
  got(options: ExtendOptions): this {
    return this.set('got', options);
  }
}

/**
 * Options of got that every request of `HttpClient` sets itself; given to `.got(...)`, they are
 * ignored and the start warns about them. Retries are off: `HttpClient` and `@Retry` own them.
 */
export const LEYYO_GOT_OPTIONS: readonly string[] = Object.freeze([
  'prefixUrl',
  'timeout',
  'signal',
  'responseType',
  'throwHttpErrors',
  'retry',
  'resolveBodyOnly',
]);

/**
 * Sends the requests of every `HttpClient` through got:
 * `GotProvider.create().got({ followRedirect: false }).client({ timeoutMs: 5000 }).attach()`.
 * `native` is the extended got instance.
 */
export class GotProvider extends HttpClientProvider<Got> {
  readonly native: Got;

  /** The setup of the got provider. */
  static create(name?: string): GotSetup {
    const factory: ProviderFactory<GotProvider, GotSetupOptions> = (o, n) => new GotProvider(n, o);
    return new GotSetup(name, factory);
  }

  protected constructor(name: string | undefined, options: Readonly<GotSetupOptions>) {
    super('got', name, options.client);
    const given = options.got ?? {};
    const ignored = LEYYO_GOT_OPTIONS.filter((key) => Object.hasOwn(given, key));
    if (ignored.length > 0) {
      logger
        .named('leyyo.http.got')
        .warn('got options are set by the http client; ignored', { options: ignored });
    }
    this.native = got.extend(
      Object.fromEntries(Object.entries(given).filter(([key]) => !ignored.includes(key))),
    );
  }

  /** Sends the request with got; every status is an answer. */
  async send(request: HttpClientRequest): Promise<HttpClientReply> {
    try {
      const res = await this.native(request.url, {
        method: request.method,
        headers: { ...request.headers },
        responseType: 'buffer',
        throwHttpErrors: false,
        retry: { limit: 0 },
        timeout: { request: request.timeoutMs },
        ...(request.body === undefined
          ? {}
          : {
              body:
                request.body instanceof Uint8Array
                  ? Buffer.from(request.body)
                  : Readable.from(request.body),
            }),
        ...(request.signal === undefined ? {} : { signal: request.signal }),
      });
      const headers: Record<string, string> = {};
      for (const [key, value] of Object.entries(res.headers)) {
        if (value !== undefined) {
          headers[key.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value;
        }
      }
      return { status: res.statusCode, headers, body: new Uint8Array(res.body) };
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
      const body = this.native.stream(request.url, {
        method: request.method,
        headers: { ...request.headers },
        throwHttpErrors: false,
        retry: { limit: 0 },
        signal: limit.signal,
        ...(request.body === undefined
          ? {}
          : {
              body:
                request.body instanceof Uint8Array
                  ? Buffer.from(request.body)
                  : Readable.from(request.body),
            }),
      });
      const res = await new Promise<{
        statusCode: number;
        headers: Record<string, string | string[] | undefined>;
      }>((resolve, reject) => {
        body.once('response', resolve);
        body.once('error', reject);
      });
      limit.headersCame();
      const headers: Record<string, string> = {};
      for (const [key, value] of Object.entries(res.headers)) {
        if (value !== undefined) {
          headers[key.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value;
        }
      }
      return {
        status: res.statusCode,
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
    if (e instanceof AbortError || request.signal?.aborted === true) {
      return HttpClientCanceledError.from(e, params);
    }
    if (e instanceof TimeoutError) {
      return HttpClientTimeoutError.from(e, { ...params, timeoutMs: request.timeoutMs });
    }
    return HttpClientNetworkError.from(e, params);
  }
}
