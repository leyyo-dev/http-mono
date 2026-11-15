import { BadGatewayError, ErrorDef } from '@leyyo/core';

/** The server answered with a body that does not match its content type, e.g. broken JSON. */
@ErrorDef({
  message: '{{method}} {{url}} answered a body that cannot be read',
  fqn: 'leyyo.http.HttpClientBodyError',
})
export class HttpClientBodyError extends BadGatewayError {}
