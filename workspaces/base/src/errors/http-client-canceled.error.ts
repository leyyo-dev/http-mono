import { BaseError, ErrorDef } from '@leyyo/core';

/** The caller canceled the request through its signal; not a failure. */
@ErrorDef({
  message: '{{method}} {{url}} was canceled',
  fqn: 'leyyo.http.HttpClientCanceledError',
})
export class HttpClientCanceledError extends BaseError {}
