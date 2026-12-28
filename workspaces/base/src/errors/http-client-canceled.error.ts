import { BaseError, ErrorDef } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The caller canceled the request through its signal; not a failure. */
@ErrorDef(FQN, {
  message: '{{method}} {{url}} was canceled',
})
export class HttpClientCanceledError extends BaseError {}
