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

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/http-fetch

The fetch provider of the Leyyo `http-client` area: `HttpClient` of `@leyyo/http` sends through
the `fetch` of Node.js, without a library.

```ts
import { FetchProvider } from '@leyyo/http-fetch';

FetchProvider.create()
  .fetch({ redirect: 'manual' }) // options of every fetch call
  .client({ timeoutMs: 5000 }) // defaults of every HttpClient
  .attach();
```

`HttpClient` sets `method`, `headers`, `body` and `signal` on every request (`LEYYO_FETCH_OPTIONS`);
given to `.fetch(...)`, they are ignored and the start warns. The time limit is an
`AbortSignal.timeout` joined with the caller's signal. `native` is the `fetch` function.
