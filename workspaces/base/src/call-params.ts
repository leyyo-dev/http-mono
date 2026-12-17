import type { ErrorParams } from '@leyyo/core';

/** The params of a call the service's log shows and its caller never gets (http-323). */
const INTERNAL_KEYS: ReadonlySet<PropertyKey> = new Set(['url', 'durationMs', 'durationKind']);

/** The params of the errors of an outgoing call. */
export interface CallParams {
  /**
   * `params` with the address of the call and its duration (`url`, `durationMs`, `durationKind`)
   * moved under `$internal` of `@leyyo/core`: the log shows them as params, the public JSON of
   * the error leaves them out, so an error a handler passes on never tells its caller where this
   * service called or how long it took. The `$internal` already there is kept; the moved values
   * win over it.
   */
  of(params: ErrorParams): ErrorParams;
}

class CallParamsImpl implements CallParams {
  of(params: ErrorParams): ErrorParams {
    const moved: ErrorParams = {};
    const rest: ErrorParams = {};
    for (const key of Reflect.ownKeys(params)) {
      const value = params[key];
      if (!INTERNAL_KEYS.has(key)) {
        rest[key] = value;
      } else if (value !== undefined) {
        moved[key] = value;
      }
    }
    if (Reflect.ownKeys(moved).length === 0) {
      return rest;
    }
    const had = rest['$internal'];
    rest['$internal'] =
      typeof had === 'object' && had !== null && !Array.isArray(had) ? { ...had, ...moved } : moved;
    return rest;
  }
}

/** Moves the address and the duration of a call under `$internal` (http-323). */
export const callParams: CallParams = new CallParamsImpl();
