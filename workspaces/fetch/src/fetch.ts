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
} from '@leyyo/http';

/** Options a fetch setup collects. */
export interface FetchSetupOptions extends HttpClientSetupOptions {
  readonly fetch?: RequestInit;
}

/** The setup of `FetchProvider`: `.fetch(...)`, `.client(...)`, `.attach()`. */
export class FetchSetup extends HttpClientSetup<FetchProvider, FetchSetupOptions> {
  /** Options of every `fetch` call (`redirect`, `keepalive`...); Leyyo overrides `LEYYO_FETCH_OPTIONS`. */
  fetch(options: RequestInit): this {
    return this.set('fetch', options);
  }
}

/**
 * Options of `fetch` that every request of `HttpClient` sets itself; given to `.fetch(...)`, they
 * are ignored and the start warns about them.
 */
export const LEYYO_FETCH_OPTIONS: readonly string[] = Object.freeze([
  'method',
  'headers',
  'body',
  'signal',
]);

/**
 * Sends the requests of every `HttpClient` through the `fetch` of Node.js, without a library:
 * `FetchProvider.create().fetch({ redirect: 'manual' }).client({ timeoutMs: 5000 }).attach()`.
 * `native` is the `fetch` function.
 */
export class FetchProvider extends HttpClientProvider<typeof fetch> {
  readonly native: typeof fetch = globalThis.fetch.bind(globalThis);
  private readonly _init: RequestInit;

  /** The setup of the fetch provider. */
  static create(name?: string): FetchSetup {
    const factory: ProviderFactory<FetchProvider, FetchSetupOptions> = (o, n) =>
      new FetchProvider(n, o);
    return new FetchSetup(name, factory);
  }

  protected constructor(name: string | undefined, options: Readonly<FetchSetupOptions>) {
    super('fetch', name, options.client);
    const given = options.fetch ?? {};
    const ignored = LEYYO_FETCH_OPTIONS.filter((key) => Object.hasOwn(given, key));
    if (ignored.length > 0) {
      logger
        .named('leyyo.http.fetch')
        .warn('fetch options are set by the http client; ignored', { options: ignored });
    }
    this._init = Object.fromEntries(
      Object.entries(given).filter(([key]) => !ignored.includes(key)),
    );
  }

  /** Sends the request with `fetch`; every status is an answer. */
  async send(request: HttpClientRequest): Promise<HttpClientReply> {
    const timeout = AbortSignal.timeout(request.timeoutMs);
    const signal =
      request.signal === undefined ? timeout : AbortSignal.any([request.signal, timeout]);
    try {
      const res = await this.native(request.url, {
        ...this._init,
        method: request.method,
        headers: { ...request.headers },
        signal,
        ...(request.body === undefined ? {} : { body: request.body }),
      });
      const headers: Record<string, string> = {};
      res.headers.forEach((value, key) => {
        headers[key] = value;
      });
      return { status: res.status, headers, body: new Uint8Array(await res.arrayBuffer()) };
    } catch (e) {
      throw this._failure(e, request, timeout);
    }
  }

  /** The error class of a failed `fetch`: canceled by the caller, timed out, or the network. */
  private _failure(e: unknown, request: HttpClientRequest, timeout: AbortSignal): Error {
    const params: ErrorParams = { method: request.method, url: request.url.split('?')[0] };
    if (request.signal?.aborted === true) {
      return HttpClientCanceledError.from(e, params);
    }
    if (timeout.aborted) {
      return HttpClientTimeoutError.from(e, { ...params, timeoutMs: request.timeoutMs });
    }
    return HttpClientNetworkError.from(e, params);
  }
}
