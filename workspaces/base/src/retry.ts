import {
  BadGatewayError,
  DeveloperError,
  GatewayTimeoutError,
  ServiceUnavailableError,
} from '@leyyo/core';
import { CircuitOpenError } from '@leyyo/util-circuit';
import { retryTool, type RetryOptions as UtilRetryOptions } from '@leyyo/util-retry';
import { HttpClientBodyError } from './errors/http-client-body.error.ts';
import { HttpClientCanceledError } from './errors/http-client-canceled.error.ts';
import { HttpClientNetworkError } from './errors/http-client-network.error.ts';
import { HttpClientResponseTooLargeError } from './errors/http-client-response-too-large.error.ts';
import { HttpClientTimeoutError } from './errors/http-client-timeout.error.ts';
import { HttpClientUpstreamError } from './errors/http-client-upstream.error.ts';
import { OidcAnswerError } from './errors/oidc-answer.error.ts';
import { OidcTokenRefusedError } from './errors/oidc-token-refused.error.ts';
import { OidcUntrustedDiscoveryError } from './errors/oidc-untrusted-discovery.error.ts';
import type { HttpMethod } from './http-method.ts';
import { checkOptions } from './provider.ts';

/**
 * How a request is tried again: the options of `@Retry`, of `HttpClient` (`retry`) and of one
 * request, on the options of `@leyyo/util-retry`. A request is tried again when the server could
 * not be reached, did not answer in time, or answered 502, 503 or 504; after a random wait up to
 * `delayMs` doubled every time (unless `isBackoff` is `false`; `jitter` of the util options, full
 * by default), or the server's `Retry-After` as it is.
 */
export interface RetryOptions extends UtilRetryOptions {
  /** Tries after the first one, 1 to 10. */
  readonly times: number;
  /**
   * The methods that are tried again; `GET`, `HEAD`, `PUT`, `DELETE` and `OPTIONS` by default,
   * which change nothing when they arrive twice. Add `POST` or `PATCH` only when the service makes
   * them safe to send twice (an idempotency key).
   */
  readonly methods?: readonly HttpMethod[];
}

/** What a failed try tells the error it threw and the request it belongs to. */
interface RetryCall {
  readonly method: HttpMethod;
  /** The address of the request, without the query; read only when it is canceled in a wait. */
  readonly url: () => string;
  readonly signal: AbortSignal | undefined;
}

/**
 * The retry policy of every request, of `HttpClient` and of `@Remote` alike: the HTTP part (which
 * methods and failures retry, the `Retry-After` of an answer); the tries, delays and waits are
 * `retryTool` of `@leyyo/util-retry`.
 */
export interface HttpRetry {
  /** Methods that change nothing when they arrive twice; tried again by default. */
  readonly idempotentMethods: readonly HttpMethod[];
  /**
   * Checks the options.
   * @throws {DeveloperError} `leyyo.http.client.invalid-retry`, `leyyo.http.client.invalid-options`,
   * `leyyo.util.retry.invalid-options` (a bad `jitter`).
   */
  check(options: RetryOptions): void;
  /** Whether the options try `method` again. */
  allows(options: RetryOptions, method: HttpMethod): boolean;
  /**
   * Whether a failure is worth another try: not reached, no answer in time, 502, 503, 504; never a
   * body that cannot be read, nor a token endpoint that refused or answered without a token.
   */
  isRetryable(e: unknown): boolean;
  /** Keeps the `Retry-After` of the answer with its error, so the next try waits for it. */
  mark<E extends object>(error: E, headers: Readonly<Record<string, string>>): E;
  /**
   * Runs `attempt`, and again as the options say while it fails with a retryable error; the last
   * error is thrown. A try that meets an open circuit (`CircuitOpenError`) after a failed try
   * throws that failure instead: the caller waited for it, the circuit only stopped the next try.
   * @throws {HttpClientCanceledError} the signal canceled the request while it waited.
   */
  run<R>(options: RetryOptions, call: RetryCall, attempt: () => Promise<R>): Promise<R>;
}

const MAX_TIMES = 10;

class HttpRetryImpl implements HttpRetry {
  readonly idempotentMethods: readonly HttpMethod[] = ['GET', 'HEAD', 'PUT', 'DELETE', 'OPTIONS'];
  /** The wait the server asked for with `Retry-After`, by the error of its answer. */
  private readonly _retryAfter = new WeakMap<object, number>();

  check(options: RetryOptions): void {
    const { times, methods } = options;
    if (!Number.isInteger(times) || times < 1 || times > MAX_TIMES) {
      throw new DeveloperError('leyyo.http.client.invalid-retry', 'A retry takes 1 to 10 times', {
        times,
        hint: 'A retry tries a request again a whole number of times, 1 to 10, so a failing service is not hammered without end.',
        fix: 'Give times from 1 to 10, e.g. @Retry({ times: 2 }), new HttpClient({ baseUrl, retry: { times: 3, delayMs: 200 } }) or client.get(path, { retry: { times: 2 } }); leave retry out for no retries.',
      });
    }
    checkOptions(options.delayMs, undefined);
    checkOptions(options.maxDelayMs, undefined);
    if (methods?.length === 0) {
      throw new DeveloperError('leyyo.http.client.invalid-retry', 'A retry names its methods', {
        hint: 'methods lists the methods a retry sends again; an empty list would never retry.',
        fix: "Leave methods out for GET, HEAD, PUT, DELETE and OPTIONS, or name them: { times: 2, methods: ['GET', 'POST'] }.",
      });
    }
    retryTool.check(options);
  }

  allows(options: RetryOptions, method: HttpMethod): boolean {
    return (options.methods ?? this.idempotentMethods).includes(method);
  }

  isRetryable(e: unknown): boolean {
    // 502 too, but asking again gives the same answer: a refused client (a 4xx of the token
    // endpoint) is refused again. A 5xx of the token endpoint keeps its class and is retried.
    if (
      // An open circuit answers at once; trying it again only waits on it.
      e instanceof CircuitOpenError ||
      e instanceof HttpClientBodyError ||
      e instanceof HttpClientResponseTooLargeError ||
      e instanceof HttpClientUpstreamError ||
      e instanceof OidcTokenRefusedError ||
      e instanceof OidcAnswerError ||
      e instanceof OidcUntrustedDiscoveryError
    ) {
      return false;
    }
    return (
      e instanceof HttpClientNetworkError ||
      e instanceof HttpClientTimeoutError ||
      e instanceof BadGatewayError ||
      e instanceof ServiceUnavailableError ||
      e instanceof GatewayTimeoutError
    );
  }

  mark<E extends object>(error: E, headers: Readonly<Record<string, string>>): E {
    const ms = retryTool.afterOf(headers['retry-after']);
    if (ms !== undefined) {
      this._retryAfter.set(error, ms);
    }
    return error;
  }

  run<R>(options: RetryOptions, call: RetryCall, attempt: () => Promise<R>): Promise<R> {
    // A try that meets an open circuit after a real failure answers that failure: the circuit only
    // stopped the next try, and the caller waited for the failure (a time limit is a 504, not the
    // 503 of the circuit; nvl-t908, server-534). It is the last error; it is not tried again.
    let failure: { readonly error: unknown } | undefined;
    const final = new WeakSet<object>();
    const tried = async (): Promise<R> => {
      try {
        return await attempt();
      } catch (e) {
        if (e instanceof CircuitOpenError && failure !== undefined) {
          if (typeof failure.error === 'object' && failure.error !== null) {
            final.add(failure.error);
          }
          throw failure.error;
        }
        failure = { error: e };
        throw e;
      }
    };
    return retryTool.run(tried, {
      ...options,
      isRetryable: (e) =>
        !(typeof e === 'object' && e !== null && final.has(e)) && this.isRetryable(e),
      waitOf: (e) => (typeof e === 'object' && e !== null ? this._retryAfter.get(e) : undefined),
      signal: call.signal,
      aborted: () => new HttpClientCanceledError({ method: call.method, url: call.url() }),
    });
  }
}

/** The retry policy of `HttpClient` and `@Remote`. */
export const httpRetry: HttpRetry = new HttpRetryImpl();
