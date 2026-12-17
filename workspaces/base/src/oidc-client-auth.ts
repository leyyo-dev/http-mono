// leyyo-define:literal
const ITEMS = ['basic', 'post'] as const;
/**
 * How a client authenticates at an OAuth token endpoint: `basic`, the id and the secret in HTTP
 * Basic (`client_secret_basic`, which every server must take); `post`, both in the form body
 * (`client_secret_post`), for a server that takes no other.
 * @see RFC 6749 2.3.1
 */
export type OidcClientAuth = (typeof ITEMS)[number];
/** The ways a client authenticates at a token endpoint. */
export const OidcClientAuthItems: readonly [OidcClientAuth, ...OidcClientAuth[]] = ITEMS;
