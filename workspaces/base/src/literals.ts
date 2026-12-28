// The literals of the package get their FQNs here (the literal files hold only their lists):
// their texts are under these FQNs, and they are `literal` stereotypes.
import { defineLiteral } from '@leyyo/core';
import { DurationKindItems } from './duration-kind.ts';
import { HttpAudienceItems } from './http-audience.ts';
import { HttpMethodItems } from './http-method.ts';
import { OidcClientAuthItems } from './oidc-client-auth.ts';
import { FQN } from './leyyo/namespace.ts';

defineLiteral(HttpMethodItems, FQN.of('HttpMethod'));
defineLiteral(DurationKindItems, FQN.of('DurationKind'));
defineLiteral(HttpAudienceItems, FQN.of('HttpAudience'));
defineLiteral(OidcClientAuthItems, FQN.of('OidcClientAuth'));
