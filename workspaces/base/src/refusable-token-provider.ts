import type { TokenProvider } from '@leyyo/util-remote';

/** The call a `RefusableTokenProvider` gives a token for. */
export interface TokenCall {
  /** The time limit of the call, so a renewal ahead of time takes only a part of it. */
  readonly timeoutMs?: number | undefined;
}

/**
 * A token provider that can be told more: the call the token is for, and that the called service
 * refused a token (401, `UNAUTHENTICATED`), which it then gives no more. The clients know it by its
 * `refuse`; another provider is called without an argument.
 */
export interface RefusableTokenProvider {
  (call?: TokenCall): ReturnType<TokenProvider>;
  /** Tells that a service refused `token`: the next call gets a new one. */
  refuse(token: string): void;
}
