import { BadGatewayError, ErrorDef } from '@leyyo/core';

/**
 * The server answered more than the client takes (`maxResponseBytes`), or an event stream sent a
 * line or an event that is too large; the rest of the answer is not read. Never tried again: the
 * server would answer the same.
 */
@ErrorDef({
  message: '{{method}} {{url}} answered more than {{limitBytes}} bytes',
  fqn: 'leyyo.http.HttpClientResponseTooLargeError',
})
export class HttpClientResponseTooLargeError extends BadGatewayError {}
