import { reviveError, type PublicError } from '@leyyo/core';

/** Keys every object has by its prototype: a field of that name from another service is dropped. */
const PROTOTYPE_KEYS: readonly string[] = ['__proto__', 'constructor', 'prototype'];

/** Tells whether a body another service answered has the shape of a public error, and revives it. */
export interface PublicErrorGuard {
  /**
   * Whether `value` has the shape of `PublicError` (`name`, `message`, `params`), so it may go to
   * `reviveError`; anything else is a body this client cannot read as an error.
   */
  is(value: unknown): value is PublicError;
  /**
   * The error of a public error another service answered (`reviveError`), its params without the
   * keys every object has by its prototype (`__proto__`, `constructor`, `prototype`), at any
   * depth: data of another service never reaches a prototype.
   */
  revive(value: PublicError): ReturnType<typeof reviveError>;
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

  revive(value: PublicError): ReturnType<typeof reviveError> {
    return reviveError({ ...value, params: this._clean(value.params) as PublicError['params'] });
  }

  /** A JSON value without prototype keys in its objects. */
  private _clean(value: unknown): unknown {
    if (Array.isArray(value)) {
      return value.map((v: unknown) => this._clean(v));
    }
    if (typeof value !== 'object' || value === null) {
      return value;
    }
    const clean: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(value)) {
      if (!PROTOTYPE_KEYS.includes(key)) {
        clean[key] = this._clean(field);
      }
    }
    return clean;
  }
}

/** Tells whether an answered body is a public error, and revives it. */
export const publicErrorGuard: PublicErrorGuard = new PublicErrorGuardImpl();
