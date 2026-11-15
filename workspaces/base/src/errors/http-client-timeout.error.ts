import { ErrorDef, GatewayTimeoutError } from '@leyyo/core';

/** The server did not answer within the timeout. */
@ErrorDef({
  message: '{{method}} {{url}} did not answer within {{timeoutMs}} ms',
  fqn: 'leyyo.http.HttpClientTimeoutError',
})
export class HttpClientTimeoutError extends GatewayTimeoutError {}
