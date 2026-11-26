import type { ProviderFactory } from '@leyyo/core';
import {
  HttpClientProvider,
  HttpClientSetup,
  type HttpClientReply,
  type HttpClientRequest,
  type HttpClientSetupOptions,
  type HttpClientStreamReply,
} from '@leyyo/http';

/** Options a fetch setup collects. */
export interface FetchSetupOptions extends HttpClientSetupOptions {
  readonly fetch?: RequestInit;
}

/** The setup of `FetchProvider`: `.fetch(...)`, `.client(...)`, `.attach()`. */
export class FetchSetup extends HttpClientSetup<FetchProvider, FetchSetupOptions> {
  /** Options of every `fetch` call (`keepalive`, `dispatcher`...); Leyyo overrides `LEYYO_FETCH_OPTIONS`. */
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
  'redirect',
]);

/**
 * Sends the requests of every `HttpClient` through the `fetch` of Node.js, without a library:
 * `FetchProvider.create().fetch({ keepalive: true }).client({ timeoutMs: 5000 }).attach()`.
 * `native` is the `fetch` function. Redirects are not followed (`redirect: 'manual'`): a 3xx is
 * the answer, so the token and the context never reach another host.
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
    this._init = this.ownOptions(options.fetch, LEYYO_FETCH_OPTIONS);
  }

  /** Sends the request with `fetch`; every status is an answer. */
  async send(request: HttpClientRequest): Promise<HttpClientReply> {
    // fetch gives no lookup: a request with addressGuard is refused (a developer error).
    this.guardOf(request);
    const timeout = AbortSignal.timeout(request.timeoutMs);
    const signal =
      request.signal === undefined ? timeout : AbortSignal.any([request.signal, timeout]);
    try {
      const res = await this.native(request.url, {
        ...this._init,
        method: request.method,
        headers: { ...request.headers },
        redirect: 'manual',
        signal,
        ...this.fetchBodyOf(request),
      });
      const headers = this.headersOf(res.headers);
      return {
        status: res.status,
        headers,
        body: await this.readLimited(
          res.body as AsyncIterable<Uint8Array> | null,
          request,
          headers,
          () => {
            void res.body?.cancel().catch(() => undefined);
          },
        ),
      };
    } catch (e) {
      throw this._failure(e, request, timeout);
    }
  }
  /**
   * Gives the answer once its headers came, its body as it comes; the time limit runs until the
   * headers.
   */
  override async stream(request: HttpClientRequest): Promise<HttpClientStreamReply> {
    this.guardOf(request);
    const limit = this.streamLimit(request);
    const fallback = (e: unknown): Error => this._failure(e, request, limit.signal);
    try {
      const res = await this.native(request.url, {
        ...this._init,
        method: request.method,
        headers: { ...request.headers },
        redirect: 'manual',
        signal: limit.signal,
        ...this.fetchBodyOf(request),
      });
      limit.headersCame();
      const body = (res.body ?? []) as AsyncIterable<Uint8Array> | Uint8Array[];
      return {
        status: res.status,
        headers: this.headersOf(res.headers),
        body: this.bodyOf(body, (e) => limit.failure(e, fallback), limit.stop),
      };
    } catch (e) {
      throw limit.failure(e, fallback);
    }
  }

  /** The error class of a failed `fetch`: canceled by the caller, timed out, or the network. */
  private _failure(e: unknown, request: HttpClientRequest, timeout: AbortSignal): Error {
    return this.failure(e, request, { isTimeout: timeout.aborted });
  }
}
