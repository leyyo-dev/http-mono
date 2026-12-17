import type { TokenProvider } from './client.ts';
import { oidcEndpoint, type GrantedToken, type OidcEndpointOptions } from './oidc-endpoint.ts';

/** Options of `oidcClientCredentials`. */
export interface OidcClientCredentialsOptions extends OidcEndpointOptions {
  /** The audience asked for (Auth0, Okta and others take it). */
  readonly audience?: string;
}

/**
 * A `tokenProvider` of `HttpClient` that takes a token by the OAuth 2.0 client-credentials grant
 * (RFC 6749, section 4.4): `grant_type=client_credentials` (with `scope` and `audience` when
 * given) posted form encoded to the token endpoint, the client authenticated by HTTP Basic
 * (`client_secret_basic`, section 2.3.1), or with `client_id` and `client_secret` in the form body
 * (`client_secret_post`) when `clientAuth` is `post`. The endpoint is `tokenUrl`, or read once from the issuer's discovery document. The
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
  oidcEndpoint.check(options, 'oidcClientCredentials');
  let cached: GrantedToken | undefined;
  let pending: Promise<string> | undefined;

  const fetchToken = async (): Promise<string> => {
    const tokenUrl = await oidcEndpoint.tokenUrlOf(options);
    cached = await oidcEndpoint.grant(tokenUrl, options, { grant_type: 'client_credentials' });
    return cached.value;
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
