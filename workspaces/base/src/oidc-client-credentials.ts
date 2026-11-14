import { DeveloperError, HTTP_ERROR_CLASSES, HttpError } from '@leyyo/core';
import { HTTP_URL_PATTERN, HttpClient, type TokenProvider } from './client.ts';
import {
  HttpClientBodyError,
  HttpClientNetworkError,
  HttpClientTimeoutError,
  OidcAnswerError,
  OidcTokenRefusedError,
} from './errors.ts';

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
  /** How long before it expires a token is renewed; 60 000 ms by default. */
  readonly earlyRefreshMs?: number;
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
 * A `tokenProvider` of `HttpClient` that takes a token by the OAuth 2.0 client-credentials grant
 * (RFC 6749, section 4.4): `grant_type=client_credentials` (with `scope` and `audience` when
 * given) posted form encoded to the token endpoint, the client authenticated by HTTP Basic
 * (`client_secret_basic`, section 2.3.1; a server that takes the secret only in the body is not
 * supported). The endpoint is `tokenUrl`, or read once from the issuer's discovery document. The
 * token is kept until `expires_in` minus `earlyRefreshMs` (5 minutes when the answer has no
 * `expires_in`), and concurrent callers share one request. A failed request is not kept: the
 * next call tries again.
 *
 * The requests go through the provider of the `http-client` area, without the correlation id and
 * the baggage of the context.
 * @throws {DeveloperError} `leyyo.http.oidc.invalid-options`.
 */
export function oidcClientCredentials(options: OidcClientCredentialsOptions): TokenProvider {
  checkOidcOptions(options);
  const earlyRefreshMs = options.earlyRefreshMs ?? DEFAULT_EARLY_REFRESH_MS;
  let tokenUrl = options.tokenUrl;
  let cached: CachedToken | undefined;
  let pending: Promise<string> | undefined;

  const fetchToken = async (): Promise<string> => {
    tokenUrl ??= await discover(options.issuer ?? '');
    const answer = await post(tokenUrl, options);
    const value = answer?.['access_token'];
    if (typeof value !== 'string' || value === '') {
      throw new OidcAnswerError({ url: tokenUrl, field: 'access_token' });
    }
    const expiresIn = answer?.['expires_in'];
    const lifetimeMs =
      typeof expiresIn === 'number' && Number.isFinite(expiresIn)
        ? expiresIn * 1000
        : DEFAULT_LIFETIME_MS;
    cached = { value, renewAt: Date.now() + lifetimeMs - earlyRefreshMs };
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

/** The token endpoint of the issuer's discovery document. */
async function discover(issuer: string): Promise<string> {
  const url = `${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`;
  const response = await clientOf(url).get<Record<string, unknown> | undefined>('');
  const endpoint = response.body?.['token_endpoint'];
  if (typeof endpoint !== 'string' || !HTTP_URL_PATTERN.test(endpoint)) {
    throw new OidcAnswerError({ url, field: 'token_endpoint' });
  }
  return endpoint;
}

/**
 * Posts the grant; a 4xx is `OidcTokenRefusedError`. A 5xx keeps the class of its status
 * (`ServiceUnavailableError`, ...), and a token endpoint that cannot be reached, does not answer in
 * time or answers a body that cannot be read keeps its own error: the endpoint is unavailable.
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
