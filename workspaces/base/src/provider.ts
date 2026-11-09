import { DeveloperError, provider, Provider, ProviderSetup } from '@leyyo/core';

/** Methods `HttpClient` sends. */
export type HttpMethod = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS';

/** Thresholds a request's duration is compared to; a request at or above one is that kind. */
export interface DurationThreshold {
  readonly warnMs?: number;
  readonly errorMs?: number;
}

/** Leyyo options of the provider (`.client(...)`): defaults of every `HttpClient`. */
export interface HttpClientOptions {
  /** Timeout of a request that gives none and whose client gives none. */
  readonly timeoutMs?: number;
  /** Thresholds of a request that gives none and whose client gives none. */
  readonly durationThreshold?: DurationThreshold;
}

/** Options a provider setup collects, by setup method. */
export interface HttpClientSetupOptions {
  readonly client?: HttpClientOptions;
}

/** The setup of an HTTP client provider: `.client(...)`, the library's own method, `.attach()`. */
export class HttpClientSetup<
  P extends HttpClientProvider,
  O extends HttpClientSetupOptions = HttpClientSetupOptions,
> extends ProviderSetup<P, O> {
  /** The options every HTTP client provider takes. */
  client(options: HttpClientOptions): this {
    return this.set('client', options);
  }
}

/** A request as `HttpClient` hands it to the provider: everything is resolved and encoded. */
export interface HttpClientRequest {
  readonly method: HttpMethod;
  /** The full URL with its query. */
  readonly url: string;
  /** Header names as given, values as strings. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: Uint8Array;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}

/** What the provider got back, whatever the status. */
export interface HttpClientReply {
  readonly status: number;
  /** Header names in lowercase; repeated headers joined with `, `. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

/**
 * Sends the requests of every `HttpClient` through an HTTP library (axios, ...). One per process;
 * the clients of target services share it. `send` answers every status the server gives; it
 * throws only `HttpClientTimeoutError`, `HttpClientNetworkError` and `HttpClientCanceledError`,
 * with `{ method, url }` in params.
 */
export abstract class HttpClientProvider<N = unknown> extends Provider<N> {
  readonly area = 'http-client';
  readonly timeoutMs: number | undefined;
  readonly durationThreshold: DurationThreshold | undefined;

  /**
   * Takes the library, the name and the options every HTTP client provider shares.
   * @throws {DeveloperError} `leyyo.http.client.invalid-options`.
   */
  protected constructor(tech: string, name: string | undefined, options: HttpClientOptions = {}) {
    super(tech, name);
    checkOptions(options.timeoutMs, options.durationThreshold);
    this.timeoutMs = options.timeoutMs;
    this.durationThreshold = options.durationThreshold;
  }

  /** Sends the request and gives back the server's answer, also for an error status. */
  abstract send(request: HttpClientRequest): Promise<HttpClientReply>;
}

/**
 * Checks a timeout and thresholds given in code: positive integers.
 * @throws {DeveloperError} `leyyo.http.client.invalid-options`.
 */
export function checkOptions(
  timeoutMs: number | undefined,
  threshold: DurationThreshold | undefined,
): void {
  const values = { timeoutMs, warnMs: threshold?.warnMs, errorMs: threshold?.errorMs };
  for (const [option, value] of Object.entries(values)) {
    if (value !== undefined && (!Number.isInteger(value) || value <= 0)) {
      throw new DeveloperError(
        'leyyo.http.client.invalid-options',
        `${option} must be a positive integer of milliseconds`,
        {
          option,
          value,
          hint: 'Timeouts and duration thresholds are whole milliseconds above zero; 0, a negative number or a fraction cannot limit or grade a request.',
          fix: `Give ${option} as a positive integer, e.g. ${option}: 5_000, on the request, on new HttpClient({ ... }) or on the provider's .client({ ... }); leave it out to use the next level's value.`,
        },
      );
    }
  }
}

provider.defineArea<HttpClientProvider>({ area: 'http-client', base: HttpClientProvider });
