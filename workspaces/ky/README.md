<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
░██         ░██      ░██                    ░██
░██         ░██      ░██                    ░██
░████████░████████░████████░████████        ░██    ░██░██    ░██
░██    ░██  ░██      ░██   ░██    ░██░██████░██   ░██ ░██    ░██
░██    ░██  ░██      ░██   ░██    ░██       ░███████  ░██    ░██
░██    ░██  ░██      ░██   ░███   ░██       ░██   ░██ ░██   ░███
░██    ░██   ░████    ░████░██░█████        ░██    ░██ ░█████░██
                           ░██                               ░██
                           ░██                         ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 http
🟩 http-client
🟩 ky
🟩 experimental

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental, no stability promise yet.

# @leyyo/http-ky

The ky provider of the Leyyo `http-client` area: `HttpClient` of `@leyyo/http` sends through ky,
over the `fetch` of Node.js. It is the only package that installs ky; applications that need ky
itself import it from here (`import { ky } from '@leyyo/http-ky'`), never from `ky` (http-t204).

```ts
import { KyProvider } from '@leyyo/http-ky';

KyProvider.create()
  .ky({ keepalive: true }) // options of ky.create
  .client({ timeoutMs: 5000 }) // defaults of every HttpClient
  .attach();
```

`HttpClient` sets the address, `method`, `headers`, `body`, `json`, `timeout`, `signal`, `retry`,
`throwHttpErrors` and `redirect` on every request (`LEYYO_KY_OPTIONS`); given to `.ky(...)`, they
are ignored and the start warns. Retries are off: `@Retry` of a remote owns them. Redirects are not
followed (`redirect: 'manual'`): a 3xx is the answer, so the token, the correlation id and the
baggage never reach another host (http-t64). `native` is the ky instance.
