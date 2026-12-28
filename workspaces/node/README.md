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
░████████  ░███████  ░████████ ░███████
░██    ░██░██    ░██░██    ░██░██    ░██
░██    ░██░██    ░██░██    ░██░█████████
░██    ░██░██    ░██░██   ░███░██
░██    ░██ ░███████  ░█████░██ ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 http
🟩 http-client
🟩 node-http
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/http-node

The `node:http` provider of the Leyyo `http-client` area: `HttpClient` of `@leyyo/http` sends
through `node:http` and `node:https`, without a library.

```ts
import { NodeClientProvider } from '@leyyo/http-node';

NodeClientProvider.create()
  .node({ maxSockets: 50 }) // options of the two agents
  .client({ timeoutMs: 5000 }) // defaults of every HttpClient
  .attach();
```

`.node(...)` takes the options of `https.Agent` (`maxSockets`, `maxFreeSockets`, `ca`, `cert`,
`key`, `proxyEnv`, ...) for both agents. Without them the agents are those of Node.js: connections
are kept, an idle one for 5 seconds (`keepAlive: true`, `timeout: 5000`). `native` is the pair,
`{ http, https }`.

- Redirects are not followed: a 3xx is the answer, so the token, the correlation id and the
  baggage never reach another host.
- A compressed answer is not opened, as with `@leyyo/http-undici`; the provider asks for none.
- `addressGuard` works; guarded requests have agents of their own, so they never take a connection
  that was opened without the check.
- A body always has its length or `Transfer-Encoding: chunked`, also with `DELETE` and `GET`, where
  Node.js writes neither by itself (http-t390).
- At the shutdown the idle connections close at once; a running request gets its answer first, for
  at most 5 seconds (http-t391).

## When to use it

`@leyyo/http-fetch` is the default of `leyyo new`. The `fetch` of Node.js parses HTTP with
WebAssembly, whose compiled code stays in memory once the first calls warmed it up (see `Memory` of
its README); `node:http` has its parser built in. Take this provider for a service that is short of
memory, for the options of the agents (a CA, a client certificate) without a dependency, or for
`addressGuard`, which `fetch` cannot do.
