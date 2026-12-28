import { BadGatewayError, ErrorDef } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * The OpenID Connect server answered without what `oidcClientCredentials` needs: a discovery
 * document without `token_endpoint`, or a token answer without `access_token`.
 */
@ErrorDef(FQN, {
  message: '{{url}} answered without {{field}}',
})
export class OidcAnswerError extends BadGatewayError {}
