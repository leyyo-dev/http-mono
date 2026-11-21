// leyyo-define:literal
const ITEMS = ['expected', 'warn', 'error'] as const;
/** How a request's duration compares to its thresholds. */
export type DurationKind = (typeof ITEMS)[number];
/** The kinds of a request's duration. */
export const DurationKindItems: readonly [DurationKind, ...DurationKind[]] = ITEMS;
