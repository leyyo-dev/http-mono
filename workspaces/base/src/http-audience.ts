// leyyo-define:literal
const ITEMS = ['internal', 'external'] as const;
/**
 * Who a client calls: `internal`, a service of the same system, which gets the call's context and
 * whose errors are revived; `external`, a third party, which gets none of the context.
 */
export type HttpAudience = (typeof ITEMS)[number];
/** The audiences of a client. */
export const HttpAudienceItems: readonly [HttpAudience, ...HttpAudience[]] = ITEMS;
