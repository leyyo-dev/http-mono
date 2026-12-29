<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
░██         ░██      ░██
░██         ░██      ░██
░████████░████████░████████░████████
░██    ░██  ░██      ░██   ░██    ░██
░██    ░██  ░██      ░██   ░██    ░██
░██    ░██  ░██      ░██   ░███   ░██
░██    ░██   ░████    ░████░██░█████
                           ░██
                           ░██

                           ░██░██          ░██
                           ░██
░██    ░██░████████  ░████████░██ ░███████ ░██
░██    ░██░██    ░██░██    ░██░██░██    ░██░██
░██    ░██░██    ░██░██    ░██░██░██       ░██
░██   ░███░██    ░██░██   ░███░██░██    ░██░██
 ░█████░██░██    ░██ ░█████░██░██ ░███████ ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 http
🟩 http-client
🟩 undici
🟩 experimental
🟩 node-only

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental, no stability promise yet.

Runtime: Node.js only (undici).

# @leyyo/http-undici

The undici provider of the Leyyo `http-client` area: `HttpClient` of `@leyyo/http` sends through
undici, the HTTP client Node.js is built on, with an `Agent` of its own. It is the only package that
installs undici; applications that need undici itself import it from here
(`import { undici } from '@leyyo/http-undici'`), never from `undici` (http-t233).

```ts
import { UndiciProvider } from '@leyyo/http-undici';

UndiciProvider.create()
  .undici({ connections: 50, keepAliveTimeout: 10_000 }) // options of the undici Agent
  .client({ timeoutMs: 5000 }) // defaults of every HttpClient
  .attach();
```

Redirects are not followed: a 3xx is the answer, as with every provider. The time limit of a request is an `AbortSignal.timeout` joined with
the caller's signal. `native` is the `Agent`; `HttpClientHost` closes it at the shutdown of the
application (the running requests are cut after 5 seconds).

## Memory

undici parses HTTP with llhttp compiled to WebAssembly, as Node.js's `fetch` does: once the first
calls warm the parser up, V8 compiles it again with its optimizing tier and keeps that code, about
55 MiB of the process's memory after 30 successful calls on Node 24.22 and about 20 MiB on Node
26.12 (2026-12-14; the heap grows 1 to 5 MiB). See the same section of `@leyyo/http-fetch` for `--liftoff-only` and the providers
over `node:http` (`@leyyo/http-node` is the one without a library).
