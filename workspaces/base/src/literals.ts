// The literals of the package get their FQNs here (the literal files hold only their lists):
// their texts are under these FQNs, and they are `literal` stereotypes.
import { defineLiteral } from '@leyyo/core';
import { DurationKindItems } from './duration-kind.ts';
import { HttpAudienceItems } from './http-audience.ts';
import { HttpMethodItems } from './http-method.ts';
import { OidcClientAuthItems } from './oidc-client-auth.ts';

defineLiteral(HttpMethodItems, 'leyyo.http.HttpMethod');
defineLiteral(DurationKindItems, 'leyyo.http.DurationKind');
defineLiteral(HttpAudienceItems, 'leyyo.http.HttpAudience');
defineLiteral(OidcClientAuthItems, 'leyyo.http.OidcClientAuth');
