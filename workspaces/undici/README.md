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

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental, no stability promise yet.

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
