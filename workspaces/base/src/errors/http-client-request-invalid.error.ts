import { ErrorDef, InternalServerError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * The HTTP library refused to build the request before anything was sent (an argument, a header
 * or a URL it cannot take: Node.js's `ERR_INVALID_*`, undici's `UND_ERR_INVALID_ARG`, a
 * `TypeError` of fetch). A mistake of this service, not of the server: it is never tried again
 * and never counts toward the client's circuit.
 */
@ErrorDef(FQN, {
  message: '{{method}} {{url}} was refused by the HTTP library before it was sent',
})
export class HttpClientRequestInvalidError extends InternalServerError {}
