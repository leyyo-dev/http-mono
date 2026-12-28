import { BadGatewayError, ErrorDef } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The server could not be reached, or the connection broke before an answer. */
@ErrorDef(FQN, {
  message: '{{method}} {{url}} could not reach the server',
})
export class HttpClientNetworkError extends BadGatewayError {}
