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
                                                                                        ░██
 ░███████ ░██    ░██░████████  ░███████ ░██░████░██████  ░████████ ░███████ ░████████░████████
░██       ░██    ░██░██    ░██░██    ░██░███         ░██░██    ░██░██    ░██░██    ░██  ░██
 ░███████ ░██    ░██░██    ░██░█████████░██     ░███████░██    ░██░█████████░██    ░██  ░██
       ░██░██   ░███░███   ░██░██       ░██    ░██   ░██░██   ░███░██       ░██    ░██  ░██
 ░███████  ░█████░██░██░█████  ░███████ ░██     ░█████░██░█████░██ ░███████ ░██    ░██   ░████
                    ░██                                        ░██
                    ░██                                  ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 http
🟩 http-client
🟩 superagent
🟩 experimental
🟩 node-only

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental, no stability promise yet.

Runtime: Node.js only (superagent).

# @leyyo/http-superagent

The superagent provider of the Leyyo `http-client` area: `HttpClient` of `@leyyo/http` sends
through superagent. It is the only package that installs superagent; applications that need
superagent itself import it from here (`import { superagent } from '@leyyo/http-superagent'`),
never from `superagent` (http-t232).

```ts
import { superagent, SuperagentProvider } from '@leyyo/http-superagent';

SuperagentProvider.create()
  .agent(superagent.agent().ca(cert)) // the agent the requests go through
  .client({ timeoutMs: 5000 }) // defaults of every HttpClient
  .attach();
```

Every request sets its headers, `redirects(0)`, `ok`, the `deadline` timeout and a parser that
keeps the body as bytes; redirects are not followed (a 3xx is the answer), so the token, the
correlation id and the baggage never reach another host (http-t64); the encoded body is sent as it is. An aborted request is ended by the caller's signal.
`native` is the agent (a new one by default).
