import { BadGatewayError, BaseError, ErrorDef, GatewayTimeoutError } from '@leyyo/core';

/** The server did not answer within the timeout. */
@ErrorDef({
  message: '{{method}} {{url}} did not answer within {{timeoutMs}} ms',
  fqn: 'leyyo.http.HttpClientTimeoutError',
})
export class HttpClientTimeoutError extends GatewayTimeoutError {}

/** The server could not be reached, or the connection broke before an answer. */
@ErrorDef({
  message: '{{method}} {{url}} could not reach the server',
  fqn: 'leyyo.http.HttpClientNetworkError',
})
export class HttpClientNetworkError extends BadGatewayError {}

/** The caller canceled the request through its signal; not a failure. */
@ErrorDef({
  message: '{{method}} {{url}} was canceled',
  fqn: 'leyyo.http.HttpClientCanceledError',
})
export class HttpClientCanceledError extends BaseError {}

/** The server answered with a body that does not match its content type, e.g. broken JSON. */
@ErrorDef({
  message: '{{method}} {{url}} answered a body that cannot be read',
  fqn: 'leyyo.http.HttpClientBodyError',
})
export class HttpClientBodyError extends BadGatewayError {}

/**
 * The token endpoint of `oidcClientCredentials` refused to give a token (a 4xx, e.g.
 * `invalid_client`); its answer is in `sensitive`. Never tried again.
 */
@ErrorDef({
  message: 'the token endpoint {{tokenUrl}} refused the client {{clientId}} with {{status}}',
  fqn: 'leyyo.http.OidcTokenRefusedError',
})
export class OidcTokenRefusedError extends BadGatewayError {}

/**
 * The OpenID Connect server answered without what `oidcClientCredentials` needs: a discovery
 * document without `token_endpoint`, or a token answer without `access_token`.
 */
@ErrorDef({
  message: '{{url}} answered without {{field}}',
  fqn: 'leyyo.http.OidcAnswerError',
})
export class OidcAnswerError extends BadGatewayError {}
