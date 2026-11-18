# Todo

## Later

- [8][low] Bring the hooks of the old `@leyyo/client` (`@OnHttpRequest`, `@OnHttpSuccess`,
  `@OnHttpError`) as middleware of the `http-client` context.
- [10][low] Let `HttpClient` carry requests that graphdb-mono's ArcadeDB and Neptune drivers need
  (2026-11-16), so `graphHttp` moves from the `http-client` provider onto `HttpClient`: a request
  signer or an own `Authorization` scheme (Neptune signs with SigV4; htp.5.2 reserves the header
  and only `Bearer` and `Basic` are written), and a raw-reply mode that returns an error status
  with its body instead of an `HttpError` (the drivers map the database's own answer; htp.6.2,
  htp.6.4).

## From the notes (user, 2026-11-17)

- [11][low] got relies on `body.once('error', reject)` (`got/src/got.ts` near 131); give it a
  permanent listener as superagent has (audit 3, 1.11).

## Docs out of date (user, 2026-11-17)

Found while writing `docs/use-cases.md`; the code is right, the docs follow it.

- [12][mid] The README says errors of another service come back as their classes; `statusError`
  (`workspaces/base/src/client.ts` near 1000) keeps a revived error only when its class matches the
  status of the answer, else it throws the status class (`NotFoundError`). Say so.
- [13][mid] Say that `durationThreshold` writes no log: it sets the duration headers and the error
  params only.

## Services as objects and tokens per service (user, 2026-11-18)

- [14][hot] Define a called service once, by FQN (`com.acme.stock`), instead of in every
  `@Remote` and `HttpClient`: its `baseUrl` from config, its identity (client credentials or the
  token exchange of [15], with its audience and scopes, or no token for a third party), its
  circuit, retry and time limits, and its `remote` name for the hub. `@Remote(StockService)`,
  `HttpClient` and the hub's endpoint reports refer to it by FQN, so one service has one circuit
  and one token setup, and each service may get a different token.
  - Decide where it lives (`@leyyo/http` or the core, if other transports such as gRPC take it too)
    and whether GraphQL subgraph names (graphql-mono [7]) refer to it.
- [15][hot] Add the OAuth 2.0 token exchange (RFC 8693) as a `tokenProvider`: the caller's token is
  exchanged for one with the target service's audience, the acting service in `act`, so a call on
  behalf of a user passes `SECURITY_JWT_AUDIENCES` of the target (leyyo/security-mono already reads
  `act`: `@DenyDelegation`, `caller.actorId`).
  - Cache the exchanged tokens by the caller's token and the target audience, never across users,
    until their expiry minus the early refresh.
  - A service not allowed to exchange fails with its own error, never falls back to its machine
    token.
