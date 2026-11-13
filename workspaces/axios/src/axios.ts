import axios, { AxiosError, type AxiosInstance, type CreateAxiosDefaults } from 'axios';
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
 * Options of axios that every request of `HttpClient` sets itself; given to `.axios(...)`, they
 * are ignored and the start warns about them.
 */
export const LEYYO_AXIOS_OPTIONS: readonly string[] = Object.freeze([
  'baseURL',
  'timeout',
  'signal',
  'responseType',
  'validateStatus',
  'transformRequest',
  'transformResponse',
]);

/** Timeout codes of axios: its own, and the one with `transitional.clarifyTimeoutError`. */
const TIMEOUT_CODES = ['ECONNABORTED', 'ETIMEDOUT'];

/**
 * Sends the requests of every `HttpClient` through axios:
 * `AxiosProvider.create().axios({ maxRedirects: 0 }).client({ timeoutMs: 5000 }).attach()`.
 * `native` is the axios instance; Leyyo never uses it beyond `request`.
 */
export class AxiosProvider extends HttpClientProvider<AxiosInstance> {
  readonly native: AxiosInstance;

  /** The setup of the axios provider. */
  static create(name?: string): AxiosSetup {
    const factory: ProviderFactory<AxiosProvider, AxiosSetupOptions> = (o, n) =>
      new AxiosProvider(n, o);
    return new AxiosSetup(name, factory);
  }

  protected constructor(name: string | undefined, options: Readonly<AxiosSetupOptions>) {
    super('axios', name, options.client);
    const given = options.axios ?? {};
    const ignored = LEYYO_AXIOS_OPTIONS.filter((key) => Object.hasOwn(given, key));
    if (ignored.length > 0) {
      logger
        .named('leyyo.http.axios')
        .warn('axios options are set by the http client; ignored', { options: ignored });
    }
    this.native = axios.create(
      Object.fromEntries(Object.entries(given).filter(([key]) => !ignored.includes(key))),
    );
  }

  /** Sends the request with axios; every status is an answer. */
  async send(request: HttpClientRequest): Promise<HttpClientReply> {
    try {
      const res = await this.native.request<Uint8Array>({
        method: request.method,
        url: request.url,
        headers: { ...request.headers },
        timeout: request.timeoutMs,
        responseType: 'arraybuffer',
        validateStatus: () => true,
        transformRequest: [(data: unknown) => data],
        transformResponse: [(data: unknown) => data],
        ...(request.body === undefined
          ? {}
          : {
              data: Buffer.from(
                request.body.buffer,
                request.body.byteOffset,
                request.body.byteLength,
              ),
            }),
        ...(request.signal === undefined ? {} : { signal: request.signal }),
      });
      return {
        status: res.status,
        headers: headersOf(res.headers),
        body: res.data instanceof Uint8Array ? res.data : new Uint8Array(res.data),
      };
    } catch (e) {
      throw failure(e, request);
    }
  }
  /**
   * Gives the answer once its headers came, its body as it comes; the time limit runs until the
   * headers.
   */
  override async stream(request: HttpClientRequest): Promise<HttpClientStreamReply> {
    const limit = this.streamLimit(request);
    const fallback = (e: unknown): Error => failure(e, request);
    try {
      const res = await this.native.request<AsyncIterable<Uint8Array>>({
        method: request.method,
        url: request.url,
        headers: { ...request.headers },
        // The limit ends at the headers; axios's own would end the stream too.
        timeout: 0,
        responseType: 'stream',
        validateStatus: () => true,
        transformRequest: [(data: unknown) => data],
        transformResponse: [(data: unknown) => data],
        signal: limit.signal,
        ...(request.body === undefined
          ? {}
          : {
              data: Buffer.from(
                request.body.buffer,
                request.body.byteOffset,
                request.body.byteLength,
              ),
            }),
      });
      limit.headersCame();
      return {
        status: res.status,
        headers: headersOf(res.headers),
        body: this.bodyOf(res.data, (e) => limit.failure(e, fallback), limit.stop),
      };
    } catch (e) {
      throw limit.failure(e, fallback);
    }
  }
}

/** Header names in lowercase, lists joined with `, `. */
function headersOf(headers: object): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || value === null) {
      continue;
    }
    out[name.toLowerCase()] = Array.isArray(value) ? value.map(String).join(', ') : String(value);
  }
  return out;
}

/** The error class of an axios failure. */
function failure(e: unknown, request: HttpClientRequest): Error {
  const params: ErrorParams = { method: request.method, url: request.url.split('?')[0] };
  if (axios.isCancel(e) || (e instanceof AxiosError && e.code === 'ERR_CANCELED')) {
    return HttpClientCanceledError.from(e, params);
  }
  if (e instanceof AxiosError && TIMEOUT_CODES.includes(e.code ?? '')) {
    return HttpClientTimeoutError.from(e, { ...params, timeoutMs: request.timeoutMs });
  }
  return HttpClientNetworkError.from(e, params);
}
