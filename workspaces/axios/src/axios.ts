import { Agent as HttpAgent } from 'node:http';
import { Agent as HttpsAgent, type AgentOptions as HttpsAgentOptions } from 'node:https';
import type { LookupFunction } from 'node:net';
import type { Readable } from 'node:stream';
import axios, {
  AxiosError,
  type AxiosInstance,
  type AxiosRequestConfig,
  type CreateAxiosDefaults,
} from 'axios';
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

/** Options an axios setup collects. */
export interface AxiosSetupOptions extends HttpClientSetupOptions {
  readonly axios?: CreateAxiosDefaults;
}

/** The setup of `AxiosProvider`: `.axios(...)`, `.client(...)`, `.attach()`. */
export class AxiosSetup extends HttpClientSetup<AxiosProvider, AxiosSetupOptions> {
  /** The options of `axios.create`, passed through; Leyyo overrides `LEYYO_AXIOS_OPTIONS`. */
  axios(options: CreateAxiosDefaults): this {
    return this.set('axios', options);
  }
}

/**
 * Options of axios that every request of `HttpClient` sets itself (`maxRedirects: 0`: redirects
 * are never followed); given to `.axios(...)`, they are ignored and the start warns about them.
 */
export const LEYYO_AXIOS_OPTIONS: readonly string[] = Object.freeze([
  'baseURL',
  'timeout',
  'signal',
  'responseType',
  'validateStatus',
  'transformRequest',
  'transformResponse',
  'maxRedirects',
  'beforeRedirect',
]);

/** Timeout codes of axios: its own, and the one with `transitional.clarifyTimeoutError`. */
const TIMEOUT_CODES = ['ECONNABORTED', 'ETIMEDOUT'];

/**
 * Sends the requests of every `HttpClient` through axios:
 * `AxiosProvider.create().axios({ maxBodyLength: 10_000_000 }).client({ timeoutMs: 5000 }).attach()`.
 * `native` is the axios instance; Leyyo never uses it beyond `request`. Redirects are not
 * followed: a 3xx is the answer, so the token and the context never reach another host.
 */
export class AxiosProvider extends HttpClientProvider<AxiosInstance> {
  readonly native: AxiosInstance;
  override readonly supportsAddressGuard = true;
  /**
   * The Node.js agents of guarded requests, by their guard's lookup: a pool of their own, so a
   * kept-alive socket an unguarded request opened is never reused without the address check.
   */
  private readonly _guarded = new Map<LookupFunction, { http: HttpAgent; https: HttpsAgent }>();

  /** The setup of the axios provider. */
  static create(name?: string): AxiosSetup {
    const factory: ProviderFactory<AxiosProvider, AxiosSetupOptions> = (o, n) =>
      new AxiosProvider(n, o);
    return new AxiosSetup(name, factory);
  }

  protected constructor(name: string | undefined, options: Readonly<AxiosSetupOptions>) {
    super('axios', name, options.client);
    this.native = axios.create(this.ownOptions(options.axios, LEYYO_AXIOS_OPTIONS));
  }

  /** Sends the request with axios; every status is an answer. */
  async send(request: HttpClientRequest): Promise<HttpClientReply> {
    const guard = this._lookupOf(request);
    try {
      const res = await this.native.request<Uint8Array>({
        method: request.method,
        url: request.url,
        headers: { ...request.headers },
        timeout: request.timeoutMs,
        responseType: 'arraybuffer',
        validateStatus: () => true,
        maxRedirects: 0,
        // axios stops reading past it and fails with ERR_BAD_RESPONSE (`_failure`).
        maxContentLength: this._limitOf(request),
        transformRequest: [(data: unknown) => data],
        transformResponse: [(data: unknown) => data],
        ...this._dataOf(request),
        ...guard,
        ...(request.signal === undefined ? {} : { signal: request.signal }),
      });
      return {
        status: res.status,
        headers: this.headersOf(res.headers),
        body: res.data instanceof Uint8Array ? res.data : new Uint8Array(res.data),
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
    const guard = this._lookupOf(request);
    const limit = this.streamLimit(request);
    const fallback = (e: unknown): Error => this._failure(e, request);
    try {
      const res = await this.native.request<AsyncIterable<Uint8Array>>({
        method: request.method,
        url: request.url,
        headers: { ...request.headers },
        // The limit ends at the headers; axios's own would end the stream too.
        timeout: 0,
        responseType: 'stream',
        validateStatus: () => true,
        maxRedirects: 0,
        transformRequest: [(data: unknown) => data],
        transformResponse: [(data: unknown) => data],
        signal: limit.signal,
        ...this._dataOf(request),
        ...guard,
      });
      limit.headersCame();
      return {
        status: res.status,
        headers: this.headersOf(res.headers),
        body: this.bodyOf(res.data, (e) => limit.failure(e, fallback), limit.stop),
      };
    } catch (e) {
      throw limit.failure(e, fallback);
    }
  }

  /** The error class of an axios failure. */
  private _failure(e: unknown, request: HttpClientRequest): Error {
    // axios has no own code for it; its message names the option.
    if (
      e instanceof AxiosError &&
      e.code === AxiosError.ERR_BAD_RESPONSE &&
      e.message.startsWith('maxContentLength')
    ) {
      return HttpClientResponseTooLargeError.from(e, {
        method: request.method,
        url: request.url.split('?')[0],
        limitBytes: this._limitOf(request),
      });
    }
    return this.failure(e, request, {
      isTimeout: e instanceof AxiosError && TIMEOUT_CODES.includes(e.code ?? ''),
      isCanceled: axios.isCancel(e) || (e instanceof AxiosError && e.code === 'ERR_CANCELED'),
    });
  }

  /** The most bytes of the answer: the request's, or the lower `maxContentLength` of `.axios(...)`. */
  private _limitOf(request: HttpClientRequest): number {
    const limit = request.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    const own = this.native.defaults.maxContentLength;
    return typeof own === 'number' && own >= 0 && own < limit ? own : limit;
  }

  /** The body of the request for axios. */
  private _dataOf(request: HttpClientRequest): { data?: Buffer | Readable } {
    const data = this.nodeBodyOf(request);
    return data === undefined ? {} : { data };
  }

  /**
   * What axios needs for a request with `addressGuard`: the guard's `lookup`, no proxy, and the
   * agents of that guard. axios follows `HTTP(S)_PROXY` and its `proxy` option otherwise, and then
   * resolves the proxy's host, never the target's, so the guard would check the wrong address;
   * and the shared agents may hold a kept-alive socket an unguarded request opened to the same
   * host, which would be taken without a lookup. Nothing for a request without the guard.
   */
  private _lookupOf(request: HttpClientRequest): {
    lookup?: NonNullable<AxiosRequestConfig['lookup']>;
    proxy?: false;
    httpAgent?: HttpAgent;
    httpsAgent?: HttpsAgent;
  } {
    const lookup = this.guardOf(request);
    if (lookup === undefined) {
      return {};
    }
    let agents = this._guarded.get(lookup);
    if (agents === undefined) {
      // The options of the agents given to `.axios(...)` (TLS, keep-alive), with the guard's lookup.
      const { httpAgent, httpsAgent } = this.native.defaults as Readonly<Record<string, unknown>>;
      agents = {
        http: new HttpAgent({ ...this._agentOptionsOf(httpAgent), lookup }),
        https: new HttpsAgent({ ...this._agentOptionsOf(httpsAgent), lookup }),
      };
      this._guarded.set(lookup, agents);
    }
    // Node's lookup function is what axios's http adapter hands to net.connect.
    return {
      lookup: lookup as NonNullable<AxiosRequestConfig['lookup']>,
      proxy: false,
      httpAgent: agents.http,
      httpsAgent: agents.https,
    };
  }

  /** The options an agent of `.axios(...)` was made with; none for another value. */
  private _agentOptionsOf(agent: unknown): HttpsAgentOptions | undefined {
    return agent instanceof HttpAgent
      ? (agent as HttpAgent & { options?: HttpsAgentOptions }).options
      : undefined;
  }

  /** Closes the agents of the guarded requests; the agents given to `.axios(...)` are the application's. */
  override close(): Promise<void> {
    for (const agents of this._guarded.values()) {
      agents.http.destroy();
      agents.https.destroy();
    }
    this._guarded.clear();
    return Promise.resolve();
  }
}
