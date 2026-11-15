import { BadGatewayError, ErrorDef } from '@leyyo/core';

/**
 * The OpenID Connect server answered without what `oidcClientCredentials` needs: a discovery
 * document without `token_endpoint`, or a token answer without `access_token`.
 */
@ErrorDef({
  message: '{{url}} answered without {{field}}',
  fqn: 'leyyo.http.OidcAnswerError',
})
export class OidcAnswerError extends BadGatewayError {}
