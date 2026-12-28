import { BadGatewayError, ErrorDef } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * The token endpoint of `oidcClientCredentials` refused to give a token (a 4xx, e.g.
 * `invalid_client`); its answer is in `sensitive`. Never tried again.
 */
@ErrorDef(FQN, {
  message: 'the token endpoint {{tokenUrl}} refused the client {{clientId}} with {{status}}',
})
export class OidcTokenRefusedError extends BadGatewayError {}
