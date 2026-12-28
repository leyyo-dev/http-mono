import { BadGatewayError, ErrorDef } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * The discovery document of the issuer of `oidcClientCredentials` cannot be trusted: its `issuer`
 * is not the one configured (RFC 8414, section 3.3), or its `token_endpoint` is not on the
 * issuer's origin (nor one of `tokenOrigins`) or not `https` outside a local run. The client
 * secret is never sent to it. Never tried again.
 * @see RFC 8414 3.3
 */
@ErrorDef(FQN, {
  message: '{{url}} answered a {{field}} that does not belong to the issuer {{issuer}}',
})
export class OidcUntrustedDiscoveryError extends BadGatewayError {}
