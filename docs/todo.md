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
