import { CommonConfig, config, DeveloperError, HTTP_ERROR_CLASSES, HttpError } from '@leyyo/core';
import { HTTP_URL_PATTERN, HttpClient, type TokenProvider } from './client.ts';
import { HttpClientBodyError } from './errors/http-client-body.error.ts';
import { HttpClientNetworkError } from './errors/http-client-network.error.ts';
import { HttpClientTimeoutError } from './errors/http-client-timeout.error.ts';
import { OidcAnswerError } from './errors/oidc-answer.error.ts';
import { OidcTokenRefusedError } from './errors/oidc-token-refused.error.ts';
import { OidcUntrustedDiscoveryError } from './errors/oidc-untrusted-discovery.error.ts';

/** Options of `oidcClientCredentials`. */
export interface OidcClientCredentialsOptions {
  /**
   * The OpenID Connect issuer; the token endpoint is read once from
   * `{issuer}/.well-known/openid-configuration`. Not needed when `tokenUrl` is given.
   */
  readonly issuer?: string;
  /** The token endpoint itself; it wins over `issuer`, nothing is discovered. */
  readonly tokenUrl?: string;
  readonly clientId: string;
  readonly clientSecret: string;
  /** The scopes asked for, separated by spaces. */
  readonly scope?: string;
  /** The audience asked for (Auth0, Okta and others take it). */
  readonly audience?: string;
  /**
   * How long before it expires a token is renewed; 60 000 ms by default, at most half of the
   * token's lifetime.
   */
  readonly earlyRefreshMs?: number;
  /**
   * Origins (`https://oauth2.example.com`) where the discovered `token_endpoint` may be besides
   * the issuer's own, for a provider whose token endpoint is on another host. None by default:
   * the client secret goes only to the issuer's origin.
   */
  readonly tokenOrigins?: readonly string[];
}

/** A token and when it must be renewed (epoch milliseconds). */
interface CachedToken {
  readonly value: string;
  readonly renewAt: number;
}

const DEFAULT_EARLY_REFRESH_MS = 60_000;
/** How long a token is kept when its answer has no `expires_in`. */
const DEFAULT_LIFETIME_MS = 300_000;
/**
 * The shortest lifetime of a token taken from `expires_in`: a lower (or negative) one would make
 * every call ask the identity provider again.
 */
const MIN_LIFETIME_MS = 30_000;
/** The longest lifetime of a token taken from `expires_in`: a token is never kept for days. */
const MAX_LIFETIME_MS = 24 * 60 * 60 * 1000;
/** Hosts of the machine itself, where `http` stays on it. */
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

/**
 * A `tokenProvider` of `HttpClient` that takes a token by the OAuth 2.0 client-credentials grant
 * (RFC 6749, section 4.4): `grant_type=client_credentials` (with `scope` and `audience` when
 * given) posted form encoded to the token endpoint, the client authenticated by HTTP Basic
 * (`client_secret_basic`, section 2.3.1; a server that takes the secret only in the body is not
 * supported). The endpoint is `tokenUrl`, or read once from the issuer's discovery document. The
 * token is kept until `expires_in` minus `earlyRefreshMs` (5 minutes when the answer has no
 * `expires_in`), and concurrent callers share one request. A failed request is not kept: the
 * next call tries again. `expires_in` is taken between 30 seconds and 24 hours, and
 * `earlyRefreshMs` is at most half of it, so a broken answer can neither keep a token for ever nor
 * make every call ask for a new one.
 *
 * A discovered token endpoint is trusted only when the document's `issuer` is the configured one
 * (RFC 8414, section 3.3) and the endpoint is on the issuer's origin (or one of `tokenOrigins`);
 * else the call fails with `OidcUntrustedDiscoveryError` and the secret is not sent. The issuer,
 * `tokenUrl` and the endpoint are `https`, but on a local run (`IS_LOCAL`) or a loopback host.
 *
 * The requests go through the provider of the `http-client` area, without the correlation id and
 * the baggage of the context.
 * @throws {DeveloperError} `leyyo.http.oidc.invalid-options`.
 * @see RFC 6749 4.4
 * @see RFC 8414 3.3
 */
export function oidcClientCredentials(options: OidcClientCredentialsOptions): TokenProvider {
  checkOidcOptions(options);
  const earlyRefreshMs = options.earlyRefreshMs ?? DEFAULT_EARLY_REFRESH_MS;
  let tokenUrl = options.tokenUrl;
  let cached: CachedToken | undefined;
  let pending: Promise<string> | undefined;

  const fetchToken = async (): Promise<string> => {
    if (tokenUrl === undefined) {
      checkSecure(options.issuer ?? '', 'issuer');
      tokenUrl = await discover(options.issuer ?? '', options.tokenOrigins ?? []);
    } else {
      checkSecure(tokenUrl, 'tokenUrl');
    }
    const answer = await post(tokenUrl, options);
    const value = answer?.['access_token'];
    if (typeof value !== 'string' || value === '') {
      throw new OidcAnswerError({ url: tokenUrl, field: 'access_token' });
    }
    const expiresIn = answer?.['expires_in'];
    const lifetimeMs =
      typeof expiresIn === 'number' && Number.isFinite(expiresIn)
        ? Math.min(Math.max(expiresIn * 1000, MIN_LIFETIME_MS), MAX_LIFETIME_MS)
        : DEFAULT_LIFETIME_MS;
    cached = {
      value,
      renewAt: Date.now() + lifetimeMs - Math.min(earlyRefreshMs, lifetimeMs / 2),
    };
    return value;
  };

  return () => {
    if (cached !== undefined && Date.now() < cached.renewAt) {
      return cached.value;
    }
    pending ??= fetchToken().finally(() => {
      pending = undefined;
    });
    return pending;
  };
}

/**
 * Checks the options given in code.
 * @throws {DeveloperError} `leyyo.http.oidc.invalid-options`.
 */
function checkOidcOptions(options: OidcClientCredentialsOptions): void {
  const invalid = (option: string, message: string, hint: string, fix: string): DeveloperError =>
    new DeveloperError('leyyo.http.oidc.invalid-options', message, { option, hint, fix });
  if (options.tokenUrl === undefined && options.issuer === undefined) {
    throw invalid(
      'issuer',
      'Give an issuer or a tokenUrl',
      'The token endpoint is either given as tokenUrl or read from the discovery document of the issuer; without both there is nowhere to ask for a token.',
      'Give the issuer (its discovery document names the token endpoint) or the endpoint itself:\noidcClientCredentials({ issuer: config.get(XConfig).issuer, clientId, clientSecret })\noidcClientCredentials({ tokenUrl: config.get(XConfig).tokenUrl, clientId, clientSecret })',
    );
  }
  for (const option of ['issuer', 'tokenUrl'] as const) {
    const value = options[option];
    if (value !== undefined && !HTTP_URL_PATTERN.test(value)) {
      throw invalid(
        option,
        `${option} must be an http(s) address without credentials or a query`,
        `${option} is the base of the requests for a token; a query or a fragment would be lost, another scheme cannot be called, and user:password@ would show in errors and logs.`,
        `Give ${option} as http(s)://host/path without user:password@, ?query or #fragment, e.g. from the config of the environment; the client authenticates with clientId and clientSecret, put scopes into scope and the audience into audience.`,
      );
    }
  }
  if (options.clientId === '' || options.clientSecret === '') {
    throw invalid(
      'clientId',
      'clientId and clientSecret cannot be empty',
      'The client authenticates at the token endpoint with clientId and clientSecret (HTTP Basic); an empty one is always refused.',
      'Pass both from the config (a secret, never written in code): oidcClientCredentials({ issuer, clientId: config.get(XConfig).clientId, clientSecret: config.get(XConfig).clientSecret }); check that the environment of this run sets them.',
    );
  }
  for (const origin of options.tokenOrigins ?? []) {
    if (!/^https?:\/\/[^/?#@]+$/.test(origin)) {
      throw invalid(
        'tokenOrigins',
        'tokenOrigins holds origins: http(s)://host[:port], without a path',
        'A discovered token endpoint is trusted when it is on the origin of the issuer or one of tokenOrigins; an origin is the scheme, the host and the port only.',
        "Give the origins of the token endpoints, e.g. tokenOrigins: ['https://oauth2.example.com'], or leave it out to accept only the issuer's origin.",
      );
    }
  }
  const { earlyRefreshMs } = options;
  if (earlyRefreshMs !== undefined && (!Number.isInteger(earlyRefreshMs) || earlyRefreshMs < 0)) {
    throw invalid(
      'earlyRefreshMs',
      'earlyRefreshMs must be an integer of milliseconds, 0 or more',
      'earlyRefreshMs is how long before it expires a token is renewed, in whole milliseconds.',
      'Give a whole number of milliseconds, e.g. earlyRefreshMs: 30_000, or leave it out for 60 000.',
    );
  }
}

/**
 * The token endpoint of the issuer's discovery document, once the document is trusted: its
 * `issuer` is the configured one (RFC 8414, section 3.3; a trailing `/` aside), and the endpoint
 * is on the issuer's origin or one of `tokenOrigins`, and `https` outside a local run.
 * @throws {OidcAnswerError} without a `token_endpoint`.
 * @throws {OidcUntrustedDiscoveryError} when the document cannot be trusted.
 * @see RFC 8414 3.3
 */
async function discover(issuer: string, tokenOrigins: readonly string[]): Promise<string> {
  const base = issuer.replace(/\/+$/, '');
  const url = `${base}/.well-known/openid-configuration`;
  const response = await clientOf(url).get<Record<string, unknown> | undefined>('');
  const endpoint = response.body?.['token_endpoint'];
  if (typeof endpoint !== 'string' || !HTTP_URL_PATTERN.test(endpoint)) {
    throw new OidcAnswerError({ url, field: 'token_endpoint' });
  }
  const given = response.body?.['issuer'];
  if (typeof given !== 'string' || given.replace(/\/+$/, '') !== base) {
    throw new OidcUntrustedDiscoveryError({ url, field: 'issuer', issuer: base });
  }
  const origin = new URL(endpoint).origin;
  const isTrusted = origin === new URL(base).origin || tokenOrigins.includes(origin);
  if (!isTrusted || !isSecure(endpoint)) {
    throw new OidcUntrustedDiscoveryError({ url, field: 'token_endpoint', issuer: base });
  }
  return endpoint;
}

/**
 * Whether an address may carry the client secret: `https`, or `http` on a local run or to a
 * loopback host, where nothing leaves the machine unencrypted.
 */
function isSecure(url: string): boolean {
  const { protocol, hostname } = new URL(url);
  return protocol === 'https:' || LOOPBACK_HOSTS.includes(hostname) || isLocalRun();
}

/** Whether the process runs on a developer machine (`IS_LOCAL` of `CommonConfig`). */
function isLocalRun(): boolean {
  try {
    return config.isLoaded && config.get(CommonConfig).isLocal;
  } catch {
    return false;
  }
}

/**
 * Refuses an `http` issuer or token URL given in code, outside a local run.
 * @throws {DeveloperError} `leyyo.http.oidc.insecure-url`.
 */
function checkSecure(url: string, option: 'issuer' | 'tokenUrl'): void {
  if (!isSecure(url)) {
    throw new DeveloperError(
      'leyyo.http.oidc.insecure-url',
      `${option} must be an https address outside a local run`,
      {
        option,
        hint: 'The client secret and the tokens travel to this address; over http anyone on the way could read them.',
        fix: `Give ${option} as https://..., from the config of the environment; http is taken only on a local run (IS_LOCAL=true) or for localhost.`,
      },
    );
  }
}

/**
 * Posts the grant; a 4xx is `OidcTokenRefusedError`. A 5xx keeps the class of its status
 * (`ServiceUnavailableError`, ...), and a token endpoint that cannot be reached, does not answer in
 * time or answers a body that cannot be read keeps its own error: the endpoint is unavailable.
 * @see RFC 6749 2.3.1
 */
async function post(
  tokenUrl: string,
  options: OidcClientCredentialsOptions,
): Promise<Record<string, unknown> | undefined> {
  const form = new URLSearchParams({ grant_type: 'client_credentials' });
  if (options.scope !== undefined) {
    form.set('scope', options.scope);
  }
  if (options.audience !== undefined) {
    form.set('audience', options.audience);
  }
  const client = clientOf(tokenUrl, {
    // RFC 6749 2.3.1: both are form encoded before they are joined, so a colon cannot clash.
    user: formEncode(options.clientId),
    password: formEncode(options.clientSecret),
  });
  try {
    const response = await client.post<Record<string, unknown> | undefined>('', form.toString(), {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    return response.body;
  } catch (e) {
    // Only a 4xx of the token endpoint is a refusal. A 5xx is the endpoint being unavailable and
    // keeps its class (retried as any 502, 503, 504); the client's own failures extend HttpError
    // too (502, 504) but say nothing about the client.
    const isFailure =
      e instanceof HttpClientNetworkError ||
      e instanceof HttpClientTimeoutError ||
      e instanceof HttpClientBodyError;
    const status = e instanceof HttpError && !isFailure ? statusOf(e) : undefined;
    if (status !== undefined && status >= 400 && status < 500) {
      throw OidcTokenRefusedError.from(e, { tokenUrl, clientId: options.clientId, status });
    }
    throw e;
  }
}

/** The status of an error answer: its `status` param, else the status of its class. */
function statusOf(e: HttpError): number | undefined {
  const given = e.params['status'];
  if (typeof given === 'number') {
    return given;
  }
  for (const [status, ErrorClass] of HTTP_ERROR_CLASSES) {
    if (e instanceof ErrorClass) {
      return status;
    }
  }
  return undefined;
}

/** A client of one address, which sends nothing of the context. */
function clientOf(url: string, basicAuth?: { user: string; password: string }): HttpClient {
  return new HttpClient({
    name: 'oidc',
    baseUrl: url,
    shouldSendCorrelationId: false,
    shouldPropagate: false,
    ...(basicAuth === undefined ? {} : { basicAuth }),
  });
}

/** `application/x-www-form-urlencoded` of one value. */
function formEncode(value: string): string {
  return new URLSearchParams({ v: value }).toString().slice(2);
}
