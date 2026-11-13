# Todo

## Later

- [7][low] Streams and retries: an upload as a stream is not in `HttpClient` yet (answers are,
  `client.stream`, 2026-11-13); retries are only on `@Remote` routes (`@Retry`).
- [8][low] Bring the hooks of the old `@leyyo/client` (`@OnHttpRequest`, `@OnHttpSuccess`,
  `@OnHttpError`) as middleware of the `http-client` context.
