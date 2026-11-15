import { BadGatewayError, ErrorDef } from '@leyyo/core';

/**
 * The token endpoint of `oidcClientCredentials` refused to give a token (a 4xx, e.g.
 * `invalid_client`); its answer is in `sensitive`. Never tried again.
 */
@ErrorDef({
  message: 'the token endpoint {{tokenUrl}} refused the client {{clientId}} with {{status}}',
  fqn: 'leyyo.http.OidcTokenRefusedError',
})
export class OidcTokenRefusedError extends BadGatewayError {}
