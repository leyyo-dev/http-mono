import {
  asl,
  CommonConfig,
  config,
  DeveloperError,
  HTTP_ERROR_CLASSES,
  HttpError,
  provider,
} from '@leyyo/core';
import { HTTP_URL_PATTERN, HttpClient } from './client.ts';
import { HttpClientDefaultConfig } from './config/http-client-default.config.ts';
import { HttpClientBodyError } from './errors/http-client-body.error.ts';
import { HttpClientNetworkError } from './errors/http-client-network.error.ts';
import { HttpClientTimeoutError } from './errors/http-client-timeout.error.ts';
import { OidcAnswerError } from './errors/oidc-answer.error.ts';
import { OidcTokenRefusedError } from './errors/oidc-token-refused.error.ts';
import { OidcUntrustedDiscoveryError } from './errors/oidc-untrusted-discovery.error.ts';
import { OidcClientAuthItems, type OidcClientAuth } from './oidc-client-auth.ts';
import { HttpClientProvider, MAX_TIMER_MS } from './provider.ts';

/** What every token provider of an OpenID Connect server is given. */
export interface OidcEndpointOptions {
  /**
   * The OpenID Connect issuer; the token endpoint is read once from
   * `{issuer}/.well-known/openid-configuration`. Not needed when `tokenUrl` is given.
   * @see OpenID Connect Discovery 4
   */
  readonly issuer?: string;
  /** The token endpoint itself; it wins over `issuer`, nothing is discovered. */
  readonly tokenUrl?: string;
  /** The client this service is at the server; it authenticates as `clientAuth` says. */
  readonly clientId: string;
  readonly clientSecret: string;
  /**
   * How the client authenticates: `basic` (HTTP Basic, `client_secret_basic`) by default, `post`
   * (`client_id` and `client_secret` in the form body, `client_secret_post`) for a server that
   * takes the secret only there, such as Infobip's.
   * @see RFC 6749 2.3.1
   */
  readonly clientAuth?: OidcClientAuth;
  /** The scopes asked for, separated by spaces. */
  readonly scope?: string;
  /** The audience asked for: the service the token is for. */
  readonly audience?: string;
  /**
   * Form fields of the token request besides the standard ones, read at every call: what the
   * server writes into the token by the caller, such as the organization of its tenant. A field
   * without a value is left out. Tokens are kept per set of values, never shared between two. The
   * fields the provider sends itself (`grant_type`, `scope`, `audience`, `client_id`, ...) are
   * refused.
   */
  readonly fields?: () => Readonly<Record<string, string | undefined>>;
  /**
   * How long before it expires a token is renewed; 60 000 ms by default, at most half of the
   * token's lifetime.
   */
  readonly earlyRefreshMs?: number;
  /**
   * How long a request to the server (the discovery, the token) may take. Left out, it is the
   * default of the `http-client` area (its provider, then `HTTP_CLIENT_TIMEOUT_MS`), else 10 000
   * ms. The `timeoutMs` of the client that uses the token is not known here.
   */
  readonly timeoutMs?: number;
  /**
   * Origins (`https://oauth2.example.com`) where the discovered `token_endpoint` may be besides
   * the issuer's own, for a provider whose token endpoint is on another host. None by default:
   * the client secret goes only to the issuer's origin.
   */
  readonly tokenOrigins?: readonly string[];
}

/** A token the server gave, when it is due for renewal and when it ends (epoch milliseconds). */
export interface GrantedToken {
  readonly value: string;
  readonly renewAt: number;
  /** The end the server gave, counted from before the request. */
  readonly expiresAt: number;
}

const DEFAULT_EARLY_REFRESH_MS = 60_000;
/** The time limit of a token request when neither the options nor the area give one. */
const DEFAULT_TIMEOUT_MS = 10_000;
/**
 * The kind of the context a token request runs in. It is shared, so it never ends with the cancel
 * or the deadline of the one call that happened to start it, nor of the one that loaded this module.
 */
const TOKEN_CONTEXT = 'oidc-token';
/** How long a token is kept when its answer has no `expires_in`. */
const DEFAULT_LIFETIME_MS = 300_000;
/**
 * The shortest lifetime of a token taken from `expires_in`: a lower (or negative) one would make
 * every call ask the identity provider again.
 */
const MIN_LIFETIME_MS = 30_000;
/** The longest lifetime of a token taken from `expires_in`: a token is never kept for days. */
const MAX_LIFETIME_MS = 24 * 60 * 60 * 1000;
/** The fields of a token request that the providers send themselves (RFC 6749, 7521, 8693). */
const RESERVED_FIELDS: readonly string[] = [
  'grant_type',
  'client_id',
  'client_secret',
  'client_assertion',
  'client_assertion_type',
  'scope',
  'audience',
  'subject_token',
  'subject_token_type',
  'actor_token',
  'actor_token_type',
  'requested_token_type',
];
/** Hosts of the machine itself, where `http` stays on it. */
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
/**
 * The token endpoint of an OpenID Connect server as the token providers use it: its discovery,
 * the checks of its address, and the grant posted to it. Not exported from the package.
 */
export interface OidcEndpoint {
  /**
   * Checks the options given in code; `name` is the provider's (`oidcClientCredentials`).
   * @throws {DeveloperError} `leyyo.http.oidc.invalid-options`.
   */
  check(options: OidcEndpointOptions, name: string): void;
  /**
   * The token endpoint: `tokenUrl`, or discovered from the issuer.
   * @throws {DeveloperError} `leyyo.http.oidc.insecure-url`.
   * @throws {OidcAnswerError} without a `token_endpoint`.
   * @throws {OidcUntrustedDiscoveryError} when the document cannot be trusted.
   */
  tokenUrlOf(options: OidcEndpointOptions): Promise<string>;
  /**
   * The `fields` of the options for the active call, those with a value, sorted by name.
   * @throws {DeveloperError} `leyyo.http.oidc.reserved-field`.
   */
  fieldsOf(options: OidcEndpointOptions): Readonly<Record<string, string>>;
  /**
   * Posts a grant (`grant_type` and its fields, with `scope` and `audience` of the options) and
   * reads the token of the answer; a 4xx is `OidcTokenRefusedError`, a 5xx keeps the class of its
   * status, and an endpoint that cannot be reached keeps its own error. `expires_in` is taken
   * between 30 seconds and 24 hours (5 minutes without it), `earlyRefreshMs` at most half of it.
   * @throws {OidcAnswerError} without an `access_token`.
   * @see RFC 6749 2.3.1
   */
  grant(
    tokenUrl: string,
    options: OidcEndpointOptions,
    fields: Readonly<Record<string, string>>,
  ): Promise<GrantedToken>;
}

class OidcEndpointImpl implements OidcEndpoint {
  check(options: OidcEndpointOptions, name: string): void {
    const invalid = (option: string, message: string, hint: string, fix: string): DeveloperError =>
      new DeveloperError('leyyo.http.oidc.invalid-options', message, { option, hint, fix });
    if (options.tokenUrl === undefined && options.issuer === undefined) {
      throw invalid(
        'issuer',
        'Give an issuer or a tokenUrl',
        'The token endpoint is either given as tokenUrl or read from the discovery document of the issuer; without both there is nowhere to ask for a token.',
        `Give the issuer (its discovery document names the token endpoint) or the endpoint itself:\n${name}({ issuer: config.get(XConfig).issuer, clientId, clientSecret })\n${name}({ tokenUrl: config.get(XConfig).tokenUrl, clientId, clientSecret })`,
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
    if (
      options.clientAuth !== undefined &&
      !(OidcClientAuthItems as readonly string[]).includes(options.clientAuth)
    ) {
      throw invalid(
        'clientAuth',
        `clientAuth must be one of ${OidcClientAuthItems.join(', ')}`,
        'The client authenticates at the token endpoint by HTTP Basic (basic) or with the id and the secret in the form body (post).',
        `Leave it out for HTTP Basic, or give the way the server takes: ${name}({ tokenUrl, clientId, clientSecret, clientAuth: 'post' }).`,
      );
    }
    if (options.clientId === '' || options.clientSecret === '') {
      throw invalid(
        'clientId',
        'clientId and clientSecret cannot be empty',
        'The client authenticates at the token endpoint with clientId and clientSecret (HTTP Basic, or the form body with clientAuth: post); an empty one is always refused.',
        `Pass both from the config (a secret, never written in code): ${name}({ issuer, clientId: config.get(XConfig).clientId, clientSecret: config.get(XConfig).clientSecret }); check that the environment of this run sets them.`,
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
    const { earlyRefreshMs, timeoutMs } = options;
    if (
      timeoutMs !== undefined &&
      (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_TIMER_MS)
    ) {
      throw invalid(
        'timeoutMs',
        'timeoutMs must be a positive integer of milliseconds',
        'timeoutMs limits a request for the discovery document or a token, in whole milliseconds, at most 2147483647.',
        'Give a whole number of milliseconds, e.g. timeoutMs: 5_000, or leave it out for the default of the http-client area, else 10 000.',
      );
    }
    if (earlyRefreshMs !== undefined && (!Number.isInteger(earlyRefreshMs) || earlyRefreshMs < 0)) {
      throw invalid(
        'earlyRefreshMs',
        'earlyRefreshMs must be an integer of milliseconds, 0 or more',
        'earlyRefreshMs is how long before it expires a token is renewed, in whole milliseconds.',
        'Give a whole number of milliseconds, e.g. earlyRefreshMs: 30_000, or leave it out for 60 000.',
      );
    }
  }

  async tokenUrlOf(options: OidcEndpointOptions): Promise<string> {
    if (options.tokenUrl !== undefined) {
      this._checkSecure(options.tokenUrl, 'tokenUrl');
      return options.tokenUrl;
    }
    this._checkSecure(options.issuer ?? '', 'issuer');
    return this._discover(options.issuer ?? '', options);
  }

  fieldsOf(options: OidcEndpointOptions): Readonly<Record<string, string>> {
    const given = Object.entries(options.fields?.() ?? {}).filter(
      (entry): entry is [string, string] => entry[1] !== undefined && entry[1] !== '',
    );
    const reserved = given.map(([name]) => name).find((name) => RESERVED_FIELDS.includes(name));
    if (reserved !== undefined) {
      throw new DeveloperError(
        'leyyo.http.oidc.reserved-field',
        `fields cannot give ${reserved}: the token provider sends it itself`,
        {
          field: reserved,
          hint: 'The grant, the client, the tokens, the scope and the audience of a token request come from the options of the provider; a second value would change what is asked for.',
          fix: 'Give scope and audience as options of the provider, and in fields only what the server reads besides the standard ones: fields: () => ({ organization: ... }).',
        },
      );
    }
    return Object.fromEntries(given.sort(([a], [b]) => (a < b ? -1 : 1)));
  }

  async grant(
    tokenUrl: string,
    options: OidcEndpointOptions,
    fields: Readonly<Record<string, string>>,
  ): Promise<GrantedToken> {
    const form = new URLSearchParams(fields);
    if (options.scope !== undefined) {
      form.set('scope', options.scope);
    }
    if (options.audience !== undefined) {
      form.set('audience', options.audience);
    }
    let client: HttpClient;
    if (options.clientAuth === 'post') {
      form.set('client_id', options.clientId);
      form.set('client_secret', options.clientSecret);
      client = this._clientOf(tokenUrl, options);
    } else {
      client = this._clientOf(tokenUrl, options, {
        // RFC 6749 2.3.1: both are form encoded before they are joined, so a colon cannot clash.
        user: this._formEncode(options.clientId),
        password: this._formEncode(options.clientSecret),
      });
    }
    const askedAt = Date.now();
    let answer: Record<string, unknown> | undefined;
    try {
      const response = await asl.run(TOKEN_CONTEXT, () =>
        client.post<Record<string, unknown> | undefined>('', form.toString(), {
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        }),
      );
      answer = response.body;
    } catch (e) {
      // Only a 4xx of the token endpoint is a refusal. A 5xx is the endpoint being unavailable and
      // keeps its class (retried as any 502, 503, 504); the client's own failures extend HttpError
      // too (502, 504) but say nothing about the client.
      const isFailure =
        e instanceof HttpClientNetworkError ||
        e instanceof HttpClientTimeoutError ||
        e instanceof HttpClientBodyError;
      const status = e instanceof HttpError && !isFailure ? this._statusOf(e) : undefined;
      if (status !== undefined && status >= 400 && status < 500) {
        throw OidcTokenRefusedError.from(e, { tokenUrl, clientId: options.clientId, status });
      }
      throw e;
    }
    const value = answer?.['access_token'];
    if (typeof value !== 'string' || value === '') {
      throw new OidcAnswerError({ url: tokenUrl, field: 'access_token' });
    }
    const expiresIn = answer?.['expires_in'];
    const givenMs =
      typeof expiresIn === 'number' && Number.isFinite(expiresIn)
        ? Math.min(expiresIn * 1000, MAX_LIFETIME_MS)
        : DEFAULT_LIFETIME_MS;
    const lifetimeMs = Math.max(givenMs, MIN_LIFETIME_MS);
    const earlyRefreshMs = options.earlyRefreshMs ?? DEFAULT_EARLY_REFRESH_MS;
    return {
      value,
      renewAt: Date.now() + lifetimeMs - Math.min(earlyRefreshMs, lifetimeMs / 2),
      expiresAt: askedAt + givenMs,
    };
  }

  /**
   * The token endpoint of the issuer's discovery document, once the document is trusted: its
   * `issuer` is the configured one (RFC 8414, section 3.3; a trailing `/` aside), and the endpoint
   * is on the issuer's origin or one of `tokenOrigins`, and `https` outside a local run.
   * @see OpenID Connect Discovery 4
   * @see RFC 8414 3.3
   */
  private async _discover(issuer: string, options: OidcEndpointOptions): Promise<string> {
    const { tokenOrigins = [] } = options;
    const base = issuer.replace(/\/+$/, '');
    const url = `${base}/.well-known/openid-configuration`;
    const response = await asl.run(TOKEN_CONTEXT, () =>
      this._clientOf(url, options).get<Record<string, unknown> | undefined>(''),
    );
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
    if (!isTrusted || !this._isSecure(endpoint)) {
      throw new OidcUntrustedDiscoveryError({ url, field: 'token_endpoint', issuer: base });
    }
    return endpoint;
  }

  /**
   * Whether an address may carry the client secret: `https`, or `http` on a local run or to a
   * loopback host, where nothing leaves the machine unencrypted.
   */
  private _isSecure(url: string): boolean {
    const { protocol, hostname } = new URL(url);
    return protocol === 'https:' || LOOPBACK_HOSTS.includes(hostname) || this._isLocalRun();
  }

  /** Whether the process runs on a developer machine (`IS_LOCAL` of `CommonConfig`). */
  private _isLocalRun(): boolean {
    try {
      return config.isLoaded && config.get(CommonConfig).isLocal;
    } catch {
      return false;
    }
  }

  /** Refuses an `http` issuer or token URL given in code, outside a local run. */
  private _checkSecure(url: string, option: 'issuer' | 'tokenUrl'): void {
    if (!this._isSecure(url)) {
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

  /** The status of an error answer: its `status` param, else the status of its class. */
  private _statusOf(e: HttpError): number | undefined {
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
  private _clientOf(
    url: string,
    options: OidcEndpointOptions,
    basicAuth?: { user: string; password: string },
  ): HttpClient {
    return new HttpClient({
      name: 'oidc',
      baseUrl: url,
      timeoutMs: this._timeoutOf(options),
      shouldSendCorrelationId: false,
      shouldPropagate: false,
      ...(basicAuth === undefined ? {} : { basicAuth }),
    });
  }

  /** The time limit of a request: the option, the default of the area, else 10 seconds. */
  private _timeoutOf(options: OidcEndpointOptions): number {
    return (
      options.timeoutMs ??
      provider.get(HttpClientProvider).timeoutMs ??
      (config.isLoaded ? config.get(HttpClientDefaultConfig).timeoutMs : undefined) ??
      DEFAULT_TIMEOUT_MS
    );
  }

  /** `application/x-www-form-urlencoded` of one value. */
  private _formEncode(value: string): string {
    return new URLSearchParams({ v: value }).toString().slice(2);
  }
}

/** The token endpoint of an OpenID Connect server, for the token providers of the package. */
export const oidcEndpoint: OidcEndpoint = new OidcEndpointImpl();
