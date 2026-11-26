import { ErrorDef, ForbiddenError } from '@leyyo/core';
import { FQN } from '../namespace.ts';

/**
 * A request of a client with `addressGuard` would go to an address that is not public: loopback,
 * private, link-local (the metadata service of a cloud), shared, multicast or reserved, given as
 * an IP or resolved from the host name. Nothing was sent; trying again does not help.
 */
@ErrorDef(FQN, {
  message: '{{host}} resolves to {{address}}, which is not a public address',
})
export class HttpClientAddressRefusedError extends ForbiddenError {}
