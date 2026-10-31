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
