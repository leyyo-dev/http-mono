import type { ErrorParams, ProviderFactory } from '@leyyo/core';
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
import { Readable } from 'node:stream';
import { Agent, request as undiciRequest } from 'undici';

/** Options an undici setup collects. */
export interface UndiciSetupOptions extends HttpClientSetupOptions {
  readonly undici?: Agent.Options;
}

/** The setup of `UndiciProvider`: `.undici(...)`, `.client(...)`, `.attach()`. */
export class UndiciSetup extends HttpClientSetup<UndiciProvider, UndiciSetupOptions> {
  /** The options of the undici `Agent` (connections, keep-alive, TLS...), passed through. */
  undici(options: Agent.Options): this {
    return this.set('undici', options);
  }
}

/**
 * Sends the requests of every `HttpClient` through undici, the HTTP client of Node.js:
 * `UndiciProvider.create().undici({ connections: 50 }).client({ timeoutMs: 5000 }).attach()`.
 * `native` is the undici `Agent` the requests go through; redirects are not followed.
 */
export class UndiciProvider extends HttpClientProvider<Agent> {
  readonly native: Agent;

  /** The setup of the undici provider. */
  static create(name?: string): UndiciSetup {
    const factory: ProviderFactory<UndiciProvider, UndiciSetupOptions> = (o, n) =>
      new UndiciProvider(n, o);
    return new UndiciSetup(name, factory);
  }

  protected constructor(name: string | undefined, options: Readonly<UndiciSetupOptions>) {
    super('undici', name, options.client);
    this.native = new Agent(options.undici);
  }

  /** Sends the request with undici; every status is an answer. */
  async send(request: HttpClientRequest): Promise<HttpClientReply> {
    const timeout = AbortSignal.timeout(request.timeoutMs);
    const signal =
      request.signal === undefined ? timeout : AbortSignal.any([request.signal, timeout]);
    try {
      const res = await undiciRequest(request.url, {
        dispatcher: this.native,
        method: request.method,
        headers: { ...request.headers },
        signal,
        ...(request.body === undefined
          ? {}
          : {
              body: request.body instanceof Uint8Array ? request.body : Readable.from(request.body),
            }),
      });
      const headers: Record<string, string> = {};
      for (const [key, value] of Object.entries(res.headers)) {
        if (value !== undefined) {
          headers[key.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value;
        }
      }
      return {
        status: res.statusCode,
        headers,
        body: new Uint8Array(await res.body.arrayBuffer()),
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
    const limit = this.streamLimit(request);
    const fallback = (e: unknown): Error => this._failure(e, request, limit.signal);
    try {
      const res = await undiciRequest(request.url, {
        dispatcher: this.native,
        method: request.method,
        headers: { ...request.headers },
        signal: limit.signal,
        // A stream may wait long for its next event; the limit ends at the headers.
        bodyTimeout: 0,
        ...(request.body === undefined
          ? {}
          : {
              body: request.body instanceof Uint8Array ? request.body : Readable.from(request.body),
            }),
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
        body: this.bodyOf(res.body, (e) => limit.failure(e, fallback), limit.stop),
      };
    } catch (e) {
      throw limit.failure(e, fallback);
    }
  }

  /** The error class of a failed request: canceled by the caller, timed out, or the network. */
  private _failure(e: unknown, request: HttpClientRequest, timeout: AbortSignal): Error {
    const params: ErrorParams = { method: request.method, url: request.url.split('?')[0] };
    if (request.signal?.aborted === true) {
      return HttpClientCanceledError.from(e, params);
    }
    const name = e instanceof Error ? e.name : '';
    if (timeout.aborted || name.endsWith('TimeoutError')) {
      return HttpClientTimeoutError.from(e, { ...params, timeoutMs: request.timeoutMs });
    }
    return HttpClientNetworkError.from(e, params);
  }
}
