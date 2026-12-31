import { oidcEndpoint, type OidcEndpointOptions } from './oidc-endpoint.ts';
import { oidcTokenCaches } from './oidc-token-cache.ts';
import type { RefusableTokenProvider } from './refusable-token-provider.ts';

/** Options of `oidcClientCredentials`. */
export interface OidcClientCredentialsOptions extends OidcEndpointOptions {
  /** The audience asked for (Auth0, Okta and others take it). */
  readonly audience?: string;
}

/** The most tokens kept when `fields` tells them apart. */
const MAX_CACHED_TOKENS = 10_000;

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
 * While the token is valid, a renewal that fails or takes longer than 2 seconds fails no call: the
 * token is used until it expires, with a warning and a new try after 30 seconds. A token the
 * called service refused with a 401 is not used again: the next call asks for a new one.
 *
 * A discovered token endpoint is trusted only when the document's `issuer` is the configured one
 * (RFC 8414, section 3.3) and the endpoint is on the issuer's origin (or one of `tokenOrigins`);
 * else the call fails with `OidcUntrustedDiscoveryError` and the secret is not sent. The issuer,
 * `tokenUrl` and the endpoint are `https`, but on a local run (`IS_LOCAL`) or a loopback host.
 *
 * `fields` adds form fields of the active call (`organization` from the caller's tenant); a token is
 * kept for each set of their values, at most 10 000.
 *
 * The requests go through the provider of the `http-client` area, without the correlation id and
 * the baggage of the context.
 * @throws {DeveloperError} `leyyo.http.oidc.invalid-options`.
 * @see RFC 6749 4.4
 * @see RFC 8414 3.3
 */
export function oidcClientCredentials(
  options: OidcClientCredentialsOptions,
): RefusableTokenProvider {
  oidcEndpoint.check(options, 'oidcClientCredentials');
  const { clientId, audience } = options;
  const cache = oidcTokenCaches.create(
    { provider: 'oidcClientCredentials', clientId, audience },
    options.fields === undefined ? 1 : MAX_CACHED_TOKENS,
  );
  return oidcTokenCaches.providerOf(() => {
    // Read here, in the call: the grant is shared and runs in a context of its own.
    const fields = oidcEndpoint.fieldsOf(options);
    return cache.tokenOf(JSON.stringify(fields), async () =>
      oidcEndpoint.grant(await oidcEndpoint.tokenUrlOf(options), options, {
        ...fields,
        grant_type: 'client_credentials',
      }),
    );
  });
}
