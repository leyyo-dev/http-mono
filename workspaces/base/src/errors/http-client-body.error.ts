import { BadGatewayError, ErrorDef } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The server answered with a body that does not match its content type, e.g. broken JSON. */
@ErrorDef(FQN, {
  message: '{{method}} {{url}} answered a body that cannot be read',
})
export class HttpClientBodyError extends BadGatewayError {}
