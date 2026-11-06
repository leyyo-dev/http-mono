# Todo

## More providers

Only axios for now (the leyyo rule `prv.4.2`); each of these comes as `@leyyo/http-{role}` in
`workspaces/{role}` and must pass `httpClientSuite` of `@leyyo/http/testing`:

- `@leyyo/http-undici` (undici)
- `@leyyo/http-got` (got)
- `@leyyo/http-ky` (ky)
- `@leyyo/http-superagent` (superagent)
- `@leyyo/http-node-fetch` (node-fetch)

## Later

- Context fields marked `propagate` are not sent yet, only the correlation id; together with the
  HTTP server reading them (leyyo/server-mono).
- Streams (upload and download) are not in `HttpClient` yet; retries are only on `@Remote` routes
  (`@Retry`).
- The hooks of the old `@leyyo/client` (`@OnHttpRequest`, `@OnHttpSuccess`, `@OnHttpError`) come as
  middleware of the `http-client` context.
- A pool of `HttpClient`s by name (`prv.6.4`, decided 2026-11-06): a client gets a `name`, and
  `httpClients.get(name)` / `find(name)` / `list()` give it back, so plugs take an HTTP client by
  name (`prv.6.3`), e.g. `httpSchedulerNotifier('panel')` of leyyo/scheduler-mono.
