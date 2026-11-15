import type { PublicError } from '@leyyo/core';

/** Tells whether a body another service answered has the shape of a public error. */
export interface PublicErrorGuard {
  /**
   * Whether `value` has the shape of `PublicError` (`name`, `message`, `params`), so it may go to
   * `reviveError`; anything else is a body this client cannot read as an error.
   */
  is(value: unknown): value is PublicError;
}

class PublicErrorGuardImpl implements PublicErrorGuard {
  is(value: unknown): value is PublicError {
    if (typeof value !== 'object' || value === null) {
      return false;
    }
    const { name, message, params } = value as Record<string, unknown>;
    return (
      typeof name === 'string' &&
      typeof message === 'string' &&
      typeof params === 'object' &&
      params !== null
    );
  }
}

/** Tells whether an answered body is a public error. */
export const publicErrorGuard: PublicErrorGuard = new PublicErrorGuardImpl();
