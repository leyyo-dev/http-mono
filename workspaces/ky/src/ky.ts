import type { ProviderFactory } from '@leyyo/core';
import {
  HttpClientProvider,
  HttpClientSetup,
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
  'redirect',
]);

/**
 * Sends the requests of every `HttpClient` through ky, over the `fetch` of Node.js:
 * `KyProvider.create().ky({ keepalive: true }).client({ timeoutMs: 5000 }).attach()`.
 * `native` is the ky instance. Redirects are not followed (`redirect: 'manual'`): a 3xx is the
 * answer, so the token and the context never reach another host.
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
    this.native = ky.create(this.ownOptions(options.ky, LEYYO_KY_OPTIONS));
  }

  /** Sends the request with ky; every status is an answer. */
  async send(request: HttpClientRequest): Promise<HttpClientReply> {
    // fetch gives no lookup: a request with addressGuard is refused (a developer error).
    this.guardOf(request);
    try {
      const res = await this.native(request.url, {
        method: request.method,
        headers: { ...request.headers },
        timeout: request.timeoutMs,
        retry: 0,
        throwHttpErrors: false,
        redirect: 'manual',
        ...this.fetchBodyOf(request),
        ...(request.signal === undefined ? {} : { signal: request.signal }),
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
      throw this._failure(e, request);
    }
  }
  /**
   * Gives the answer once its headers came, its body as it comes; the time limit runs until the
   * headers.
   */
  override async stream(request: HttpClientRequest): Promise<HttpClientStreamReply> {
    this.guardOf(request);
    const limit = this.streamLimit(request);
    const fallback = (e: unknown): Error => this._failure(e, request);
    try {
      const res = await this.native(request.url, {
        method: request.method,
        headers: { ...request.headers },
        timeout: false,
        retry: 0,
        throwHttpErrors: false,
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

  /** The error class of a failed request: canceled by the caller, timed out, or the network. */
  private _failure(e: unknown, request: HttpClientRequest): Error {
    return this.failure(e, request, { isTimeout: e instanceof TimeoutError });
  }
}
