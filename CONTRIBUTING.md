# Contributing

Leyyo monorepo of outgoing HTTP (the leyyo `prv`, `mon` and `htp` rules). The base package of the
`http-client` area, `@leyyo/http` (the area, `HttpClient`, `@Remote` on the contract of
`@leyyo/common-http`, its errors and the test providers under `@leyyo/http/testing`; the shared provider tests are in
`@leyyo/http-testing`), lives in `workspaces/base`; every provider lives in
`workspaces/{role}` and is published as `@leyyo/http-{role}` (`workspaces/axios` is
`@leyyo/http-axios`). The root `workspaces` field lists them in build order. The developer tools (bump, commit,
publish, banner) come from the global leyyo CLI (`npm i -g @leyyo/cli-runner`); nothing a CI
runs needs it.

## Dependencies

- `@leyyo/core` and `@leyyo/common-http` (the HTTP contract) come from the registry
  (leyyo/common-mono publishes them). It and `@leyyo/http`
  are peer dependencies of every provider, and dev dependencies for its own tests; `@leyyo/http`
  is linked from `workspaces/base` (`"*"`).
- `@leyyo/util-retry` (leyyo/util-mono) is a peer and a dev dependency of `@leyyo/http`: `httpRetry`
  keeps the HTTP part (methods, retryable failures and statuses, `HttpClientBodyError`, the
  `Retry-After` of an answer, streams) and runs the tries with `retryTool`. Retries are never
  written again here (the leyyo `prd.5.4` rule); other areas use `@leyyo/util-retry` for their own.
- `@leyyo/app-infra` (leyyo/app-mono) is no dependency of any kind, not even an optional peer
  (the leyyo `inf.8.1` rule): `httpClientMetrics` creates its metrics through `metricFactory` of
  `@leyyo/core`, which `@leyyo/app-infra` plugs itself into, so this repository builds and tests
  without leyyo/app-mono (whose `@leyyo/app-config-client` builds on `@leyyo/http`) and the two
  repositories form no cycle. Tests use the recorder of `testTool.infra()` (`@leyyo/core/testing`).
- A provider package is the only one that installs its library, and re-exports it.
- Inside this repository packages resolve to their source through the `@leyyo/http-mono`
  condition (tsconfig `customConditions`, Vitest `resolve.conditions`), in builds to `dist/`.
  Every Leyyo monorepo has its own condition, so packages of another one resolve to their `dist/`.

## Code

The code rules of leyyo/common-mono's `CONTRIBUTING.md` apply here as they are: English, JSDoc on
every export, `.ts` extensions in relative imports, `import type`, full strictness, no `any`,
standard TC39 decorators, `@leyyo/core` imported first.

- Literals (`HttpMethod`) have a file of their own and are registered in
  `src/literals.ts` under `leyyo.http.*`; their texts are in `src/assets/i18n/en.json`, checked
  by a test.
- What every provider does the same way (ignored library options, the error of a failure, the
  answer's headers, the request body) is a protected method of `HttpClientProvider`; a provider
  only says what its library reports.
- `HttpClient` does everything that is the same for every library (URL, query, headers,
  encoding, errors, duration); a provider only sends and maps its library's failures. The time
  limits are there too: the deadline of a try of `request` (`timeoutMs` over the headers and the
  body, whatever the library's own timeout means) and the idle limit of a stream's body
  (`streamIdleTimeoutMs`); a provider never adds its own.
- Retries have one implementation, `httpRetry` (`workspaces/base/src/retry.ts`, not exported):
  `HttpClient` runs the tries (`retry` of the client or the request), `@Retry` and `@Remote` only
  hand it their options, and an event stream's reconnect loop sends with `retry: false` and uses
  the same `isRetryable` and `wait`. The `Retry-After` of an error answer travels with its error in
  a `WeakMap`, never in its params.
- `httpHookTransport` (the HTTP transport of hooks, leyyo/common-mono `docs/hooks.md`),
  `oidcClientCredentials` and `oidcTokenExchange` (`tokenProvider`s, sharing the token endpoint of
  `src/oidc-endpoint.ts`) are built on `HttpClient` only, never on a provider;
  requests of their own (the token endpoint) send nothing of the context.
- `httpHookTransport`'s `consume` sends `mode`, `group` and `instance` with every poll, `after`
  only for `broadcast` and `ack=on` only for `shared`; for `shared` the server keeps the cursor
  per group, and the items whose handler ran are acknowledged after the batch. `group` falls back to
  `systemInfo.serviceName` and `instance` to `systemInfo.hostname` of `@leyyo/core`, as in the
  broker transport. A refused `request` rejects with the error the client revives from the body.

## Tests

- Vitest; tests live in each package's `test/` folder as `*.test.ts`, named by their id
  (`[http-t12] ...`, numbers from `commands/next-id.cjs` of leyyo/common-mono).
- `describe`/`test` are imported from `vitest` (never `it`); assertions use `node:assert`
  (`import { strict as assert } from 'node:assert'`), and `testMatch` of `@leyyo/core/testing`
  where it has no form (`same`, `like`, `error`, `anyOf`, `text`, `someOf`). Never Vitest's
  `expect`; ESLint asks for `test` and for an assertion in every test.
- Every provider runs `httpClientSuite` against a local server; no test reaches the network.
- Shared helpers come from `@leyyo/core/testing` (`testTool`: config sources, `errorOf`, `codeOf`,
  `settle`, ...), also in `httpClientSuite`; never copy them into a test file.
- Every package has `src/leyyo/guard.ts` as the first import of its entry point and runs `guardSuite`.
- Tests of the base use `FakeHttpClientProvider` of `@leyyo/http/testing` when they need a
  provider that records the requests; no test file declares its own.
- Test runs are quiet: console output shows only for failing tests, and test workers write
  nothing to stdout (`vitest.setup.ts`).

## Notes on streamed bodies of `fetch` (2026-12-29, http-393)

- Node.js cancels the body of a `Response` that was collected while nobody held a reader of it, so
  a stream read a moment later ended cleanly and empty, broken or not. It showed as http-t328
  failing now and then on ky, and hit `@leyyo/http-fetch` the same way. `bodyOf` of
  `HttpClientProvider` takes the reader at once; a provider that gives back a `ReadableStream`
  passes it through `bodyOf`. A body nobody reads still ends its request (`droppedStreams`).

## Notes on the default provider (2026-12-14)

- The `leyyo` runner and the applications `leyyo new` makes attach `@leyyo/http-fetch`, and it stays
  the default (decided by the user, 2026-12-14). Node.js's `fetch` is undici, whose HTTP parser
  (llhttp) is WebAssembly; once the first calls warm it up, V8 compiles it again with its optimizing
  tier and keeps that code. 30 successful calls grow a process by about 55 MiB on Node 24.22 and
  about 20 MiB on Node 26.12 (the heap 1 to 5 MiB); a provider over `node:http` about 2 to 6 MiB;
  `--liftoff-only` about 23 MiB on Node 24 and 4 on Node 26. Every process using `fetch` or undici
  pays it, NestJS too; it was the gap of the hung-downstream sample of leyyo/vs-nest-mono
  (todo server-534 of leyyo/common-mono). The `## Memory` sections of the fetch and undici READMEs
  tell applications how to avoid it.
- Re-measured with Leyyo rows on `@leyyo/http-axios` (vs-nestjs, 2026-12-14): on the same stack
  Leyyo uses as much memory as NestJS or less in every row (highest RSS with a time limit 172.0
  MiB on axios, 204.1 on fetch, 182.2 NestJS; with the breaker 145.0, 171.5 and 182.2); fetch costs
  a service that calls others 30 to 40 MiB. The user kept fetch as the default with these numbers
  (2026-12-14).
- It stays the default now that `@leyyo/http-node` exists too (2026-12-29, http-396): the price is
  fixed, about 27 MiB once per process, while `fetch` is what developers know, and memory is one
  attached provider away. The base README says the price where the provider is chosen.
  `@leyyo/http-node` itself is not measured yet.

## Notes on `Unbranded` (2026-12-23, todo cli-884)

- `remoteContract.of` takes off only the brands of formats (`Format` and `Constrained` of
  `@leyyo/rule-types`); a brand of the project (`UserId`, `OrderId`) is still asked for, since it
  keeps two ids apart (decided by the user, 2026-12-23). Before, every brand of a primitive went.
- The type has one definition, in `@leyyo/rule-types` (`Unbranded`), re-exported here. It cannot
  be written here without that package: the brand's key is a `unique symbol` declared there, and
  no shape tells it from a project's own symbol. So `@leyyo/rule-types` is a peer dependency of
  `@leyyo/http`, for its types only (`import type`; it has no dependency and nothing of it is
  loaded at runtime). Living there, publishers and producers use the same type without
  `@leyyo/http` (the agent's choice, 2026-12-23).
- A value with the brand of a format and a brand of the project keeps both: a brand cannot be
  taken out of an intersection of a primitive, and dropping both would drop the project's.

## Before committing

`npm run check` must pass. Packages version on their own: every commit raises the version of each package it changes and leaves the others as they are. Stage the files (`git add`), then `leyyo commit "<message>"` raises the build number of the changed packages when needed (`leyyo bump minor -w <workspace>` and the like for a bigger step). The pre-commit hook (`leyyo guard`) refuses a commit that leaves a changed package at its version in `HEAD` or moves the version of a package that did not change.
