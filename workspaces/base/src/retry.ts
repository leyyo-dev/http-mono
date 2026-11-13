import {
  BadGatewayError,
  DeveloperError,
  GatewayTimeoutError,
  ServiceUnavailableError,
} from '@leyyo/core';
import {
  HttpClientBodyError,
  HttpClientCanceledError,
  HttpClientNetworkError,
  HttpClientTimeoutError,
} from './errors.ts';
import { checkOptions, type HttpMethod } from './provider.ts';

/**
 * How a request is tried again: the options of `@Retry`, of `HttpClient` (`retry`) and of one
 * request. A request is tried again when the server could not be reached, did not answer in time,
 * or answered 502, 503 or 504; after `delayMs` doubled every time, or the server's `Retry-After`.
 */
export interface RetryOptions {
  /** Tries after the first one, 1 to 10. */
  readonly times: number;
  /** The wait before the first try again; doubled every time. 100 ms by default. */
  readonly delayMs?: number;
  /**
   * The longest wait: a doubled delay stops growing there, and a `Retry-After` of the server
   * longer than it ends the tries (the error is thrown). 30 000 ms by default.
   */
  readonly maxDelayMs?: number;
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

/** The retry policy of every request, of `HttpClient` and of `@Remote` alike. */
export interface HttpRetry {
  /** Methods that change nothing when they arrive twice; tried again by default. */
  readonly idempotentMethods: readonly HttpMethod[];
  /**
   * Checks the options.
   * @throws {DeveloperError} `leyyo.http.client.invalid-retry`, `leyyo.http.client.invalid-options`.
   */
  check(options: RetryOptions): void;
  /** Whether the options try `method` again. */
  allows(options: RetryOptions, method: HttpMethod): boolean;
  /** Whether a failure is worth another try: not reached, no answer in time, 502, 503, 504. */
  isRetryable(e: unknown): boolean;
  /** Keeps the `Retry-After` of the answer with its error, so the next try waits for it. */
  mark<E extends object>(error: E, headers: Readonly<Record<string, string>>): E;
  /**
   * Runs `attempt`, and again as the options say while it fails with a retryable error; the last
   * error is thrown.
   * @throws {HttpClientCanceledError} the signal canceled the request while it waited.
   */
  run<R>(options: RetryOptions, call: RetryCall, attempt: () => Promise<R>): Promise<R>;
  /** Waits `ms`; a signal that aborts ends the wait early. */
  wait(ms: number, signal?: AbortSignal): Promise<void>;
}

const MAX_TIMES = 10;
const DELAY_MS = 100;
const MAX_DELAY_MS = 30_000;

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
  }

  allows(options: RetryOptions, method: HttpMethod): boolean {
    return (options.methods ?? this.idempotentMethods).includes(method);
  }

  isRetryable(e: unknown): boolean {
    if (e instanceof HttpClientBodyError) {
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
    const ms = this._afterOf(headers['retry-after']);
    if (ms !== undefined) {
      this._retryAfter.set(error, ms);
    }
    return error;
  }

  async run<R>(options: RetryOptions, call: RetryCall, attempt: () => Promise<R>): Promise<R> {
    const maxDelayMs = options.maxDelayMs ?? MAX_DELAY_MS;
    for (let tries = 0; ; tries++) {
      try {
        return await attempt();
      } catch (e) {
        if (tries >= options.times || !this.isRetryable(e)) {
          throw e;
        }
        const asked = typeof e === 'object' && e !== null ? this._retryAfter.get(e) : undefined;
        if (asked !== undefined && asked > maxDelayMs) {
          throw e;
        }
        const delayMs = asked ?? Math.min((options.delayMs ?? DELAY_MS) * 2 ** tries, maxDelayMs);
        await this.wait(delayMs, call.signal);
        if (call.signal?.aborted === true) {
          throw new HttpClientCanceledError({ method: call.method, url: call.url() });
        }
      }
    }
  }

  wait(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal?.aborted === true) {
        resolve();
        return;
      }
      const done = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal?.addEventListener('abort', done, { once: true });
    });
  }

  /** The milliseconds of a `Retry-After`: seconds, or an HTTP date; `undefined` when unreadable. */
  private _afterOf(value: string | undefined): number | undefined {
    if (value === undefined) {
      return undefined;
    }
    const text = value.trim();
    if (/^\d+$/.test(text)) {
      return Number(text) * 1000;
    }
    const at = Date.parse(text);
    return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
  }
}

/** The retry policy of `HttpClient` and `@Remote`. */
export const httpRetry: HttpRetry = new HttpRetryImpl();
