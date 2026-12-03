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

    ░████           ░██            ░██
   ░██              ░██            ░██
░████████░███████░████████░███████ ░████████
   ░██  ░██    ░██  ░██  ░██    ░██░██    ░██
   ░██  ░█████████  ░██  ░██       ░██    ░██
   ░██  ░██         ░██  ░██    ░██░██    ░██
   ░██   ░███████    ░████░███████ ░██    ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 http
🟩 http-client
🟩 fetch
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/http-fetch

The fetch provider of the Leyyo `http-client` area: `HttpClient` of `@leyyo/http` sends through
the `fetch` of Node.js, without a library.

```ts
import { FetchProvider } from '@leyyo/http-fetch';

FetchProvider.create()
  .fetch({ keepalive: true }) // options of every fetch call
  .client({ timeoutMs: 5000 }) // defaults of every HttpClient
  .attach();
```

`HttpClient` sets `method`, `headers`, `body`, `signal` and `redirect` on every request
(`LEYYO_FETCH_OPTIONS`); given to `.fetch(...)`, they are ignored and the start warns. Redirects
are not followed (`redirect: 'manual'`): a 3xx is the answer, so the token, the correlation id and
the baggage never reach another host (http-t64). The time limit is an
`AbortSignal.timeout` joined with the caller's signal. `native` is the `fetch` function.
