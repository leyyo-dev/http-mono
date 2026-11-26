import { DeveloperError, type ProviderFactory } from '@leyyo/core';
import {
  HttpClientProvider,
  HttpClientSetup,
  type HttpClientReply,
  type HttpClientRequest,
  type HttpClientSetupOptions,
  type HttpClientStreamReply,
} from '@leyyo/http';
import type { LookupFunction } from 'node:net';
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
  override readonly supportsAddressGuard = true;
  private readonly _options: Agent.Options | undefined;
  /** The agents of guarded requests, by their guard's lookup: the same options, that lookup. */
  private readonly _guarded = new Map<LookupFunction, Agent>();

  /** The setup of the undici provider. */
  static create(name?: string): UndiciSetup {
    const factory: ProviderFactory<UndiciProvider, UndiciSetupOptions> = (o, n) =>
      new UndiciProvider(n, o);
    return new UndiciSetup(name, factory);
  }

  protected constructor(name: string | undefined, options: Readonly<UndiciSetupOptions>) {
    super('undici', name, options.client);
    this._options = options.undici;
    this.native = new Agent(options.undici);
  }

  /**
   * Closes the undici `Agent` the provider made: its idle keep-alive connections at once, the
   * requests still running when they end, cut after `CLOSE_TIMEOUT_MS`.
   */
  override async close(): Promise<void> {
    const guarded = [...this._guarded.values()];
    this._guarded.clear();
    await Promise.all([this.native, ...guarded].map((a) => this._closeAgent(a)));
  }

  /** Closes one agent: its idle connections at once, the running requests cut after a while. */
  private async _closeAgent(agent: Agent): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => {
        resolve('late');
      }, CLOSE_TIMEOUT_MS);
      timer.unref();
    });
    try {
      if ((await Promise.race([agent.close(), late])) === 'late') {
        await agent.destroy();
      }
    } finally {
      clearTimeout(timer);
    }
  }

  /** Sends the request with undici; every status is an answer. */
  async send(request: HttpClientRequest): Promise<HttpClientReply> {
    const dispatcher = this._dispatcherOf(request);
    const timeout = AbortSignal.timeout(request.timeoutMs);
    const signal =
      request.signal === undefined ? timeout : AbortSignal.any([request.signal, timeout]);
    try {
      const res = await undiciRequest(request.url, {
        dispatcher,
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
    const dispatcher = this._dispatcherOf(request);
    const limit = this.streamLimit(request);
    const fallback = (e: unknown): Error => this._failure(e, request, limit.signal);
    try {
      const res = await undiciRequest(request.url, {
        dispatcher,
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

  /** The agent of a request: the guarded one of its lookup when it has `addressGuard`. */
  private _dispatcherOf(request: HttpClientRequest): Agent {
    const lookup = this.guardOf(request);
    if (lookup === undefined) {
      return this.native;
    }
    let agent = this._guarded.get(lookup);
    if (agent === undefined) {
      const connect = this._options?.connect;
      if (typeof connect === 'function') {
        throw new DeveloperError(
          'leyyo.http.undici.address-guard-connector',
          'A connector function of undici cannot be guarded',
          {
            hint: 'addressGuard connects through its own lookup, which undici takes only in the connect options; a connector function of .undici({ connect }) opens sockets Leyyo cannot see.',
            fix: 'Give .undici({ connect: { ...options } }) as options instead of a function, or use another provider for the clients with addressGuard.',
          },
        );
      }
      agent = new Agent({ ...this._options, connect: { ...connect, lookup } });
      this._guarded.set(lookup, agent);
    }
    return agent;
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
