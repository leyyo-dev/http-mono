import { BadGatewayError, ErrorDef } from '@leyyo/core';

/** The server could not be reached, or the connection broke before an answer. */
@ErrorDef({
  message: '{{method}} {{url}} could not reach the server',
  fqn: 'leyyo.http.HttpClientNetworkError',
})
export class HttpClientNetworkError extends BadGatewayError {}
