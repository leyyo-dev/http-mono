import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { logger, ServiceUnavailableError, timeLimits } from '@leyyo/core';
import type { GrantedToken } from './oidc-endpoint.ts';
import type { RefusableTokenProvider, TokenCall } from './refusable-token-provider.ts';
import { FQN } from './leyyo/namespace.ts';

/** How long a call waits for an early renewal while the current token is still valid. */
const EARLY_WAIT_MS = 2000;
/** The part of a call's own time limit that wait may take. */
const EARLY_WAIT_PART = 4;
/** After an early renewal failed, how long the current token is used before the next try. */
const EARLY_RETRY_MS = 30_000;
/** The most refused tokens remembered; the oldest go first. */
const MAX_REFUSED = 10_000;

const log = logger.named(FQN.of('OidcTokenCache'));

/** The time limit of the call that asks for a token. Only the client sets it. */
const callLimit = new AsyncLocalStorage<number>();

/** The tokens the called services refused, by hash: a driver may wrap a provider, the token stays. */
const refused = new Set<string>();

/** A granted token and until when it is used after a renewal failed. */
interface KeptToken {
  readonly granted: GrantedToken;
  retryAt: number;
}

/** The granted tokens of one token provider, by key. */
interface OidcTokenCache {
  /**
   * The token of `key`: the kept one until `renewAt`, then the one of `grant`, which concurrent
   * callers share. When that renewal fails or is slow, the kept one is given until it expires,
   * unless a service refused it or `drop` took it away.
   */
  tokenOf(key: string, grant: () => Promise<GrantedToken>): string | Promise<string>;
  /** Forgets the token of `key`. */
  drop(key: string): void;
}

/** What the clients tell the caches. Not exported from the package. */
export interface OidcTokenCaches {
  /** A new cache of at most `max` tokens; `params` name its provider in the log. */
  create(params: Readonly<Record<string, unknown>>, max: number): OidcTokenCache;
  /** Runs a token provider for a call that may take `timeoutMs`. */
  within<T>(timeoutMs: number, work: () => T): T;
  /** The token provider of `read`: it takes the limit of a call and hears of a refused token. */
  providerOf(read: () => string | Promise<string>): RefusableTokenProvider;
  /**
   * Remembers that a service refused `token` (401): no cache gives it again, unless the token
   * server grants it anew.
   */
  refuse(token: string): void;
}

class OidcTokenCacheImpl implements OidcTokenCache {
  private readonly _kept = new Map<string, KeptToken>();
  private readonly _pending = new Map<string, Promise<string>>();
  private readonly _params: Readonly<Record<string, unknown>>;
  private readonly _max: number;

  constructor(params: Readonly<Record<string, unknown>>, max: number) {
    this._params = params;
    this._max = max;
  }

  tokenOf(key: string, grant: () => Promise<GrantedToken>): string | Promise<string> {
    const kept = this._usable(key);
    if (kept !== undefined && Date.now() < kept.granted.renewAt) {
      return kept.granted.value;
    }
    const isValid = kept !== undefined && Date.now() < kept.granted.expiresAt;
    if (isValid && Date.now() < kept.retryAt) {
      return kept.granted.value;
    }
    let request = this._pending.get(key);
    if (request === undefined) {
      request = this._renew(key, grant).finally(() => {
        this._pending.delete(key);
      });
      this._pending.set(key, request);
    }
    return isValid ? this._early(key, kept, request) : request;
  }

  drop(key: string): void {
    this._kept.delete(key);
  }

  private async _renew(key: string, grant: () => Promise<GrantedToken>): Promise<string> {
    const granted = await grant();
    // A server may give the token it gave before while that is valid (PayPal does). Given again after
    // the 401, it counts: kept as refused, every later call would ask for a token of its own.
    refused.delete(hashOf(granted.value));
    if (this._kept.size >= this._max && !this._kept.has(key)) {
      this._dropOld();
    }
    this._kept.set(key, { granted, retryAt: 0 });
    return granted.value;
  }

  /** The token of an early renewal, or the kept one when the renewal gives none in time. */
  private async _early(key: string, kept: KeptToken, request: Promise<string>): Promise<string> {
    const failure = await this._failureOf(request);
    const isValid = this._usable(key) === kept && Date.now() < kept.granted.expiresAt;
    if (failure === undefined || !isValid) {
      return request;
    }
    if (Date.now() >= kept.retryAt) {
      kept.retryAt = Date.now() + EARLY_RETRY_MS;
      log.warn('The token was not renewed; the current one is used', failure, {
        ...this._params,
        expiresAt: new Date(kept.granted.expiresAt).toISOString(),
      });
    }
    return kept.granted.value;
  }

  /** Why an early renewal gave nothing in time; `undefined` when it did. */
  private async _failureOf(request: Promise<string>): Promise<unknown> {
    const limitMs = callLimit.getStore() ?? Infinity;
    const timeoutMs = Math.max(1, Math.min(EARLY_WAIT_MS, Math.floor(limitMs / EARLY_WAIT_PART)));
    if (await timeLimits.outlasts(request, timeoutMs)) {
      return new ServiceUnavailableError({ op: 'oidc-token', timeoutMs });
    }
    try {
      await request;
      return undefined;
    } catch (e) {
      return e;
    }
  }

  /** The kept token of `key`, unless a service refused it. */
  private _usable(key: string): KeptToken | undefined {
    const kept = this._kept.get(key);
    if (kept !== undefined && refused.size > 0 && refused.has(hashOf(kept.granted.value))) {
      this._kept.delete(key);
      return undefined;
    }
    return kept;
  }

  /** Drops the expired tokens, then the oldest ones, until a tenth of the room is free. */
  private _dropOld(): void {
    const now = Date.now();
    for (const [key, { granted }] of this._kept) {
      if (Math.max(granted.expiresAt, granted.renewAt) <= now) {
        this._kept.delete(key);
      }
    }
    const keep = this._max - Math.max(1, Math.floor(this._max / 10));
    for (const key of this._kept.keys()) {
      if (this._kept.size <= keep) {
        break;
      }
      this._kept.delete(key);
    }
  }
}

class OidcTokenCachesImpl implements OidcTokenCaches {
  create(params: Readonly<Record<string, unknown>>, max: number): OidcTokenCache {
    return new OidcTokenCacheImpl(params, max);
  }

  within<T>(timeoutMs: number, work: () => T): T {
    return callLimit.run(timeoutMs, work);
  }

  providerOf(read: () => string | Promise<string>): RefusableTokenProvider {
    return Object.assign(
      (call?: TokenCall) =>
        call?.timeoutMs === undefined ? read() : this.within(call.timeoutMs, read),
      {
        refuse: (token: string) => {
          this.refuse(token);
        },
      },
    );
  }

  refuse(token: string): void {
    refused.add(hashOf(token));
    if (refused.size > MAX_REFUSED) {
      for (const oldest of refused) {
        refused.delete(oldest);
        break;
      }
    }
  }
}

/** The hash a refused token is remembered by, never the token itself. */
function hashOf(token: string): string {
  return createHash('sha256').update(token).digest('base64url');
}

/** The token caches of the OpenID Connect token providers, and what the client tells them. */
export const oidcTokenCaches: OidcTokenCaches = new OidcTokenCachesImpl();
