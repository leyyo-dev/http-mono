# Todo

## More providers

Only axios for now (the leyyo rule `prv.4.2`); each of these comes as `@leyyo/http-{role}` in
`workspaces/{role}` and must pass `httpClientSuite` of `@leyyo/http/testing`:

- [1][low] Add `@leyyo/http-undici` (undici).
- [2][low] Add `@leyyo/http-got` (got).
- [3][low] Add `@leyyo/http-ky` (ky).
- [4][low] Add `@leyyo/http-superagent` (superagent).
- [5][low] Add `@leyyo/http-node-fetch` (node-fetch).

## Later

- [6][mid] Send the context fields marked `propagate`: today only the correlation id is sent;
  together with the HTTP server reading them (leyyo/server-mono).
- [7][low] Streams and retries: streams (upload and download) are not in `HttpClient` yet; retries
  are only on `@Remote` routes (`@Retry`).
- [8][low] Bring the hooks of the old `@leyyo/client` (`@OnHttpRequest`, `@OnHttpSuccess`,
  `@OnHttpError`) as middleware of the `http-client` context.
- [9][mid] A pool of `HttpClient`s by name (`prv.6.4`, decided 2026-11-06): a client gets a `name`,
  and `httpClients.get(name)` / `find(name)` / `list()` give it back, so plugs take an HTTP client
  by name (`prv.6.3`), e.g. `httpSchedulerNotifier('panel')` of leyyo/scheduler-mono.
