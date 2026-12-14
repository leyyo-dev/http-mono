<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
░██         ░██      ░██                                          ░██
░██         ░██      ░██                                          ░██
░████████░████████░████████░████████         ░████████ ░███████░████████
░██    ░██  ░██      ░██   ░██    ░██░██████░██    ░██░██    ░██  ░██
░██    ░██  ░██      ░██   ░██    ░██       ░██    ░██░██    ░██  ░██
░██    ░██  ░██      ░██   ░███   ░██       ░██   ░███░██    ░██  ░██
░██    ░██   ░████    ░████░██░█████         ░█████░██ ░███████    ░████
                           ░██                     ░██
                           ░██               ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 http
🟩 http-client
🟩 got
🟩 experimental
🟩 node-only

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental, no stability promise yet.

Runtime: Node.js only (got).

# @leyyo/http-got

The got provider of the Leyyo `http-client` area: `HttpClient` of `@leyyo/http` sends through got.
It is the only package that installs got; applications that need got itself import it from here
(`import { got } from '@leyyo/http-got'`), never from `got` (http-t202).

```ts
import { GotProvider } from '@leyyo/http-got';

GotProvider.create()
  .got({ http2: true }) // options of got.extend
  .client({ timeoutMs: 5000 }) // defaults of every HttpClient
  .attach();
```

`HttpClient` sets `prefixUrl`, `timeout`, `signal`, `responseType`, `throwHttpErrors`, `retry`,
`resolveBodyOnly` and `followRedirect` on every request (`LEYYO_GOT_OPTIONS`); given to `.got(...)`,
they are ignored and the start warns. Retries are off: `@Retry` of a remote owns them. Redirects
are not followed: a 3xx is the answer, so the token, the correlation id and the baggage never
reach another host (http-t64). `native` is the extended got.
