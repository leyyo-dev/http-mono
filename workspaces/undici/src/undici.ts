import type { ProviderFactory } from '@leyyo/core';
import {
  HttpClientProvider,
  HttpClientSetup,
  type HttpClientReply,
  type HttpClientRequest,
  type HttpClientSetupOptions,
  type HttpClientStreamReply,
} from '@leyyo/http';
import type { Readable } from 'node:stream';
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

/** How long `close` waits for the running requests before it cuts them. */
const CLOSE_TIMEOUT_MS = 5_000;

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

  /**
   * Closes the undici `Agent` the provider made: its idle keep-alive connections at once, the
   * requests still running when they end, cut after `CLOSE_TIMEOUT_MS`.
   */
  override async close(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => {
        resolve('late');
      }, CLOSE_TIMEOUT_MS);
      timer.unref();
    });
    try {
      if ((await Promise.race([this.native.close(), late])) === 'late') {
        await this.native.destroy();
      }
    } finally {
      clearTimeout(timer);
    }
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
        ...this._bodyOf(request),
      });
      const headers = this.headersOf(res.headers);
      return {
        status: res.statusCode,
        headers,
        body: await this.readLimited(res.body, request, headers, () => {
          res.body.destroy();
        }),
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
        ...this._bodyOf(request),
      });
      limit.headersCame();
      return {
        status: res.statusCode,
        headers: this.headersOf(res.headers),
        body: this.bodyOf(res.body, (e) => limit.failure(e, fallback), limit.stop),
      };
    } catch (e) {
      throw limit.failure(e, fallback);
    }
  }

  /** The error class of a failed request: canceled by the caller, timed out, or the network. */
  private _failure(e: unknown, request: HttpClientRequest, timeout: AbortSignal): Error {
    const name = e instanceof Error ? e.name : '';
    return this.failure(e, request, {
      isTimeout: timeout.aborted || name.endsWith('TimeoutError'),
    });
  }

  /** The body of the request for undici. */
  private _bodyOf(request: HttpClientRequest): { body?: Buffer | Readable } {
    const body = this.nodeBodyOf(request);
    return body === undefined ? {} : { body };
  }
}
