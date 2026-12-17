import { Agent as HttpAgent } from 'node:http';
import { Agent as HttpsAgent } from 'node:https';
import type { LookupFunction } from 'node:net';
import type { Readable } from 'node:stream';
import type { ProviderFactory } from '@leyyo/core';
import {
  DEFAULT_MAX_RESPONSE_BYTES,
  HttpClientProvider,
  HttpClientResponseTooLargeError,
  HttpClientSetup,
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
 * ignored and the start warns about them. Retries are off: `HttpClient` and `@Retry` own them;
 * redirects are never followed.
 */
export const LEYYO_GOT_OPTIONS: readonly string[] = Object.freeze([
  'prefixUrl',
  'timeout',
  'signal',
  'responseType',
  'throwHttpErrors',
  'retry',
  'resolveBodyOnly',
  'followRedirect',
]);

/**
 * Sends the requests of every `HttpClient` through got:
 * `GotProvider.create().got({ http2: true }).client({ timeoutMs: 5000 }).attach()`.
 * `native` is the extended got instance. Redirects are not followed: a 3xx is the answer, so the
 * token and the context never reach another host.
 */
export class GotProvider extends HttpClientProvider<Got> {
  readonly native: Got;
  override readonly supportsAddressGuard = true;
  /**
   * The Node.js agents of guarded requests, by their guard's lookup: a pool of their own, so a
   * kept-alive socket an unguarded request opened is never reused without the address check.
   */
  private readonly _guarded = new Map<LookupFunction, { http: HttpAgent; https: HttpsAgent }>();

  /** The setup of the got provider. */
  static create(name?: string): GotSetup {
    const factory: ProviderFactory<GotProvider, GotSetupOptions> = (o, n) => new GotProvider(n, o);
    return new GotSetup(name, factory);
  }

  protected constructor(name: string | undefined, options: Readonly<GotSetupOptions>) {
    super('got', name, options.client);
    this.native = got.extend(this.ownOptions(options.got, LEYYO_GOT_OPTIONS));
  }

  /** Sends the request with got; every status is an answer. */
  async send(request: HttpClientRequest): Promise<HttpClientReply> {
    const guard = this._lookupOf(request);
    const limit = request.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    // Ends the request once its body passes the limit; got reads the body whole.
    const over = new AbortController();
    try {
      const pending = this.native(request.url, {
        method: request.method,
        headers: { ...request.headers },
        responseType: 'buffer',
        throwHttpErrors: false,
        retry: { limit: 0 },
        followRedirect: false,
        ...guard,
        timeout: { request: request.timeoutMs },
        ...this._bodyOf(request),
        signal:
          request.signal === undefined
            ? over.signal
            : AbortSignal.any([request.signal, over.signal]),
      });
      void pending.on('downloadProgress', (progress: { transferred: number; total?: number }) => {
        if (
          !over.signal.aborted &&
          // The total of a HEAD is the Content-Length of the GET answer; it has no body.
          (progress.transferred > limit ||
            (request.method !== 'HEAD' && (progress.total ?? 0) > limit))
        ) {
          over.abort();
        }
      });
      const res = await pending;
      return {
        status: res.statusCode,
        headers: this.headersOf(res.headers),
        body: new Uint8Array(res.body),
      };
    } catch (e) {
      if (over.signal.aborted) {
        throw HttpClientResponseTooLargeError.from(e, {
          method: request.method,
          url: request.url.split('?')[0],
          limitBytes: limit,
        });
      }
      throw this._failure(e, request);
    }
  }
  /**
   * Gives the answer once its headers came, its body as it comes; the time limit runs until the
   * headers.
   */
  override async stream(request: HttpClientRequest): Promise<HttpClientStreamReply> {
    const guard = this._lookupOf(request);
    const limit = this.streamLimit(request);
    const fallback = (e: unknown): Error => this._failure(e, request);
    try {
      const body = this.native.stream(request.url, {
        method: request.method,
        headers: { ...request.headers },
        throwHttpErrors: false,
        retry: { limit: 0 },
        followRedirect: false,
        ...guard,
        signal: limit.signal,
        ...this._bodyOf(request),
      });
      // The body is read when the caller iterates it, maybe much later or never: an error until
      // then (a reset connection, a broken gzip), also a second one, keeps a listener and never
      // ends the process. It stays on the stream, and the iteration throws it.
      body.on('error', () => undefined);
      const res = await new Promise<{
        statusCode: number;
        headers: Record<string, string | string[] | undefined>;
      }>((resolve, reject) => {
        body.once('response', resolve);
        body.once('error', reject);
      });
      limit.headersCame();
      return {
        status: res.statusCode,
        headers: this.headersOf(res.headers),
        body: this.bodyOf(body, (e) => limit.failure(e, fallback), limit.stop),
      };
    } catch (e) {
      throw limit.failure(e, fallback);
    }
  }

  /** The error class of a failed request: canceled by the caller, timed out, or the network. */
  private _failure(e: unknown, request: HttpClientRequest): Error {
    return this.failure(e, request, {
      isTimeout: e instanceof TimeoutError,
      isCanceled: e instanceof AbortError,
    });
  }

  /** The body of the request for got. */
  private _bodyOf(request: HttpClientRequest): { body?: Buffer | Readable } {
    const body = this.nodeBodyOf(request);
    return body === undefined ? {} : { body };
  }

  /**
   * The `dnsLookup` of got for a request with `addressGuard`, and the agents of that guard: the
   * shared ones may hold a kept-alive socket an unguarded request opened to the same host, which
   * would be taken without a lookup. Nothing for a request without the guard.
   */
  private _lookupOf(request: HttpClientRequest): {
    dnsLookup?: LookupFunction;
    agent?: { http: HttpAgent; https: HttpsAgent };
  } {
    const lookup = this.guardOf(request);
    if (lookup === undefined) {
      return {};
    }
    let agents = this._guarded.get(lookup);
    if (agents === undefined) {
      agents = { http: new HttpAgent({ lookup }), https: new HttpsAgent({ lookup }) };
      this._guarded.set(lookup, agents);
    }
    return { dnsLookup: lookup, agent: agents };
  }

  /** Closes the agents of the guarded requests; the agents given to `.got(...)` are the application's. */
  override close(): Promise<void> {
    for (const agents of this._guarded.values()) {
      agents.http.destroy();
      agents.https.destroy();
    }
    this._guarded.clear();
    return Promise.resolve();
  }
}
