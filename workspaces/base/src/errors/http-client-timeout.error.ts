import { ErrorDef, GatewayTimeoutError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The server did not answer within the timeout. */
@ErrorDef(FQN, {
  message: '{{method}} {{url}} did not answer within {{timeoutMs}} ms',
})
export class HttpClientTimeoutError extends GatewayTimeoutError {}
