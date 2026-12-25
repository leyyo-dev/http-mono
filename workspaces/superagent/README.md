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

**Behaviour change (2026-12-24):**

- The agent the provider makes keeps no cookies (http-t362). It carries the requests of the whole
  process, so the session cookie of one user went out with the next request of another, over that
  request's own `Cookie` header. Send a cookie with the request (`headers: { Cookie }`). An agent given
  with `.agent(superagent.agent())` still keeps and sends them, for every `HttpClient` of the
  provider: only for a target the application calls as one user.
- A request whose signal aborted already, or aborts (or whose `timeoutMs` ends) while its body stream
  is read, is never sent, and the stream is destroyed at once, also while it has no next chunk
  (http-t363, http-t364, http-t371); another source (a generator) is left at its next chunk. Before, the
  caller got the error while the request still went out and was carried out.
