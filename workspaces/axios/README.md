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

                    ░██

 ░██████  ░██    ░██░██ ░███████  ░███████
      ░██  ░██  ░██ ░██░██    ░██░██
 ░███████   ░█████  ░██░██    ░██ ░███████
░██   ░██  ░██  ░██ ░██░██    ░██       ░██
 ░█████░██░██    ░██░██ ░███████  ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 http
🟩 http-client
🟩 axios

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/http-axios

The axios provider of the Leyyo `http-client` area: `HttpClient` of `@leyyo/http` sends through it.
It is the only package that installs axios; applications that need axios itself import it from
here (`import { axios } from '@leyyo/http-axios'`), never from `axios`.

```ts
import { AxiosProvider } from '@leyyo/http-axios';

AxiosProvider.create()
  .axios({ maxRedirects: 0 }) // options of axios.create
  .client({ timeoutMs: 5000 }) // defaults of every HttpClient
  .attach();
```

`HttpClient` sets `baseURL`, `timeout`, `signal`, `responseType`, `validateStatus`,
`transformRequest` and `transformResponse` on every request (`LEYYO_AXIOS_OPTIONS`); given to
`.axios(...)`, they are ignored and the start warns. `native` is the axios instance.
