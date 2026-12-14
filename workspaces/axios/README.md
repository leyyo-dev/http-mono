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
🟩 experimental
🟩 node-only

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental, no stability promise yet.

Runtime: Node.js only (axios).

# @leyyo/http-axios

The axios provider of the Leyyo `http-client` area: `HttpClient` of `@leyyo/http` sends through it.
It is the only package that installs axios; applications that need axios itself import it from
here (`import { axios } from '@leyyo/http-axios'`), never from `axios` (http-t39).

```ts
import { AxiosProvider } from '@leyyo/http-axios';

AxiosProvider.create()
  .axios({ maxBodyLength: 10_000_000 }) // options of axios.create
  .client({ timeoutMs: 5000 }) // defaults of every HttpClient
  .attach();
```

`HttpClient` sets `baseURL`, `timeout`, `signal`, `responseType`, `validateStatus`,
`transformRequest`, `transformResponse`, `maxRedirects` and `beforeRedirect` on every request
(`LEYYO_AXIOS_OPTIONS`); given to `.axios(...)`, they are ignored and the start warns. Redirects
are not followed (`maxRedirects: 0`): a 3xx is the answer, so the token, the correlation id and the
baggage never reach another host (http-t64). `native` is the axios instance.
