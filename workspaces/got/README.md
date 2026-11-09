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

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/http-got

The got provider of the Leyyo `http-client` area: `HttpClient` of `@leyyo/http` sends through got.
It is the only package that installs got; applications that need got itself import it from here
(`import { got } from '@leyyo/http-got'`), never from `got`.

```ts
import { GotProvider } from '@leyyo/http-got';

GotProvider.create()
  .got({ followRedirect: false }) // options of got.extend
  .client({ timeoutMs: 5000 }) // defaults of every HttpClient
  .attach();
```

`HttpClient` sets `prefixUrl`, `timeout`, `signal`, `responseType`, `throwHttpErrors`, `retry` and
`resolveBodyOnly` on every request (`LEYYO_GOT_OPTIONS`); given to `.got(...)`, they are ignored and
the start warns. Retries are off: `@Retry` of a remote owns them. `native` is the extended got.
