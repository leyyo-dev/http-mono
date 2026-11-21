// leyyo-define:literal
const ITEMS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const;
/**
 * Methods `HttpClient` sends; uppercase, as HTTP writes them (RFC 9110).
 * @see RFC 9110
 */
export type HttpMethod = (typeof ITEMS)[number];
/** The methods `HttpClient` sends. */
export const HttpMethodItems: readonly [HttpMethod, ...HttpMethod[]] = ITEMS;
