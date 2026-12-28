import { ErrorDef, ForbiddenError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * A client with `addressGuard` was given an address that would leave the machine without TLS
 * (`http://` off loopback): the address came from a user (a webhook, an import from a link), so it
 * is refused like any address the guard refuses, not as a mistake of the code. Nothing was sent;
 * trying again does not help.
 */
@ErrorDef(FQN, {
  message: '{{host}} is not reached over https',
})
export class HttpClientInsecureAddressError extends ForbiddenError {}
