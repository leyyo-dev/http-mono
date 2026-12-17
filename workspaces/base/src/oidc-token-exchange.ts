import { createHash } from 'node:crypto';
import { AUTH_TOKEN, callScope, DeveloperError } from '@leyyo/core';
import type { TokenProvider } from './client.ts';
import { oidcEndpoint, type GrantedToken, type OidcEndpointOptions } from './oidc-endpoint.ts';

/** Options of `oidcTokenExchange`. */
export interface OidcTokenExchangeOptions extends OidcEndpointOptions {
  /**
   * The audience of the exchanged token: the target service, as its `SECURITY_JWT_AUDIENCES`
   * names it (`velo.stock`). Required: a token for every audience is what the exchange avoids.
   */
  readonly audience: string;
  /**
   * The token of this service itself, sent as `actor_token`, so the server writes this service
   * into the `act` claim (RFC 8693, section 4.1); usually `oidcClientCredentials({ ... })`. A
   * server that takes the acting client from its authentication (Keycloak) needs none.
   */
  readonly actorToken?: TokenProvider;
  /**
   * The caller's token to exchange; the `AUTH_TOKEN` of the active call (what `@leyyo/security`
   * writes for a verified caller) when not given.
   */
  readonly subjectToken?: () => string | undefined;
  /** The most exchanged tokens kept, one per caller's token; 10 000 by default. */
  readonly maxCachedTokens?: number;
}

/** The type of an OAuth 2.0 access token in a token exchange (RFC 8693, section 3). */
const ACCESS_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:access_token';
const GRANT_TYPE = 'urn:ietf:params:oauth:grant-type:token-exchange';
const DEFAULT_MAX_CACHED_TOKENS = 10_000;

/**
 * A `tokenProvider` that exchanges the caller's token for one meant for the target service, by
 * the OAuth 2.0 token exchange (RFC 8693): a call made on behalf of a user carries the user, with
 * the target's `audience`, and the acting service in `act` when `actorToken` is given, so the
 * target's `SECURITY_JWT_AUDIENCES` accepts it and `@DenyDelegation` and `caller.actorId` of
 * `@leyyo/security` see who acts. The client authenticates as in
 * `oidcClientCredentials` (HTTP Basic, or the form body with `clientAuth: 'post'`); the endpoint is found the same way and checked the same way.
 *
 * An exchanged token is kept by the caller's token (a hash of it), never shared between callers,
 * until its `expires_in` minus `earlyRefreshMs`; concurrent calls of one caller share one
 * request. A server that refuses the exchange (this service may not exchange, or the caller's
 * token is no longer good) fails the call with `OidcTokenRefusedError`; the provider never falls
 * back to a token of this service alone.
 * ```ts
 * @RemoteService({
 *   baseUrl: () => config.get(StockConfig).baseUrl,
 *   token: oidcTokenExchange({ issuer, clientId, clientSecret, audience: 'velo.stock' }),
 * })
 * export class StockService {}
 * ```
 * @throws {DeveloperError} `leyyo.http.oidc.invalid-options`; at a call,
 * `leyyo.http.oidc.no-subject-token` outside a call with a verified caller.
 * @see RFC 8693
 */
export function oidcTokenExchange(options: OidcTokenExchangeOptions): TokenProvider {
  oidcEndpoint.check(options, 'oidcTokenExchange');
  checkExchangeOptions(options);
  const maxCached = options.maxCachedTokens ?? DEFAULT_MAX_CACHED_TOKENS;
  const cached = new Map<string, GrantedToken>();
  const pending = new Map<string, Promise<string>>();
  let tokenUrl: string | undefined;

  const exchange = async (key: string, subject: string): Promise<string> => {
    tokenUrl ??= await oidcEndpoint.tokenUrlOf(options);
    const actor = await options.actorToken?.();
    const granted = await oidcEndpoint.grant(tokenUrl, options, {
      grant_type: GRANT_TYPE,
      subject_token: subject,
      subject_token_type: ACCESS_TOKEN_TYPE,
      requested_token_type: ACCESS_TOKEN_TYPE,
      ...(actor === undefined || actor === ''
        ? {}
        : { actor_token: actor, actor_token_type: ACCESS_TOKEN_TYPE }),
    });
    if (cached.size >= maxCached) {
      dropOld(cached, maxCached);
    }
    cached.set(key, granted);
    return granted.value;
  };

  return () => {
    const subject = (options.subjectToken ?? activeToken)();
    if (subject === undefined || subject === '') {
      throw new DeveloperError(
        'leyyo.http.oidc.no-subject-token',
        `No caller's token to exchange for ${options.audience}`,
        {
          audience: options.audience,
          hint: "The token exchange passes on the token of the caller; outside a call, or in a call whose caller was not verified with a token, there is none, and the service's own token is never sent in its place.",
          fix: 'Call the service from a call authenticated with a token (@Authenticate of @leyyo/security), or give the work that has no caller a client with its own token: tokenProvider: oidcClientCredentials({ ... }).',
        },
      );
    }
    const key = createHash('sha256').update(subject).digest('base64url');
    const token = cached.get(key);
    if (token !== undefined && Date.now() < token.renewAt) {
      return token.value;
    }
    let request = pending.get(key);
    if (request === undefined) {
      request = exchange(key, subject).finally(() => {
        pending.delete(key);
      });
      pending.set(key, request);
    }
    return request;
  };
}

/** The `AUTH_TOKEN` of the active call. */
function activeToken(): string | undefined {
  return callScope()?.find(AUTH_TOKEN);
}

/** Drops the expired tokens, then the oldest ones, until a tenth of the room is free. */
function dropOld(cached: Map<string, GrantedToken>, max: number): void {
  const now = Date.now();
  for (const [key, token] of cached) {
    if (token.renewAt <= now) {
      cached.delete(key);
    }
  }
  const keep = max - Math.max(1, Math.floor(max / 10));
  for (const key of cached.keys()) {
    if (cached.size <= keep) {
      break;
    }
    cached.delete(key);
  }
}

/**
 * Checks the options of the exchange itself.
 * @throws {DeveloperError} `leyyo.http.oidc.invalid-options`.
 */
function checkExchangeOptions(options: OidcTokenExchangeOptions): void {
  const { audience, maxCachedTokens } = options;
  if (typeof audience !== 'string' || audience === '') {
    throw new DeveloperError(
      'leyyo.http.oidc.invalid-options',
      'oidcTokenExchange needs the audience of the target service',
      {
        option: 'audience',
        hint: 'The exchanged token is for one service: the one whose SECURITY_JWT_AUDIENCES names this audience.',
        fix: "Give the audience of the target: oidcTokenExchange({ issuer, clientId, clientSecret, audience: 'velo.stock' })",
      },
    );
  }
  if (
    maxCachedTokens !== undefined &&
    !(Number.isInteger(maxCachedTokens) && maxCachedTokens > 0)
  ) {
    throw new DeveloperError(
      'leyyo.http.oidc.invalid-options',
      'maxCachedTokens must be a whole number above 0',
      {
        option: 'maxCachedTokens',
        hint: 'One exchanged token is kept per caller; the limit keeps the memory bounded.',
        fix: 'Give a whole number, e.g. maxCachedTokens: 5000, or leave it out for 10 000.',
      },
    );
  }
}
