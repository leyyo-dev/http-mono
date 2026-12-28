import { BadGatewayError, ErrorDef } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * The remote service answered an error that is not passed on to this service's caller: a 401 or
 * 403 (the remote refused this service, not the caller; `shouldPassAuthErrors` passes it), or an
 * `error` event of an event stream whose class this client does not trust (an external client, a
 * class without an error status). `status` holds the remote's status when it gave one, the body
 * goes to `sensitive`. Asking again gives the same answer: it is never tried again and never
 * counts toward the client's circuit.
 */
@ErrorDef(FQN, {
  message: '{{method}} {{url}} answered an error that is not passed on',
})
export class HttpClientUpstreamError extends BadGatewayError {}
