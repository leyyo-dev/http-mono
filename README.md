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

░█████████████  ░███████ ░████████  ░███████
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██ ░███████ ░██    ░██ ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

_Common interfaces and adapters for HTTP clients._

🟩 leyyo
🟩 monorepo

🟦 typescript

🟥 x-monorepo

# @leyyo/http-mono

Outgoing HTTP of the Leyyo platform for Node.js: the `http-client` area, `HttpClient` and its
errors (`@leyyo/http`), and the providers that send the requests through an HTTP library. The core
(`@leyyo/core`) lives in leyyo/common-mono and is installed from the registry. Each workspace
versions on its own.

| Workspace                                                                            | Package                                                                          | What it is                                                                     |
| ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| [base](https://github.com/leyyo-dev/http-mono/tree/main/workspaces/base)             | [`@leyyo/http`](https://www.npmjs.com/package/@leyyo/http)                       | the `http-client` area, `HttpClient`, its errors (`x-be-component`)            |
| [testing](https://github.com/leyyo-dev/http-mono/tree/main/workspaces/testing)       | [`@leyyo/http-testing`](https://www.npmjs.com/package/@leyyo/http-testing)       | the shared provider and guard tests, on Vitest; a dev dependency of tests only |
| [signers](https://github.com/leyyo-dev/http-mono/tree/main/workspaces/signers)       | [`@leyyo/http-signers`](https://www.npmjs.com/package/@leyyo/http-signers)       | request signers of cloud providers (Tencent, Azure, Alibaba, Huawei, AWS)      |
| [axios](https://github.com/leyyo-dev/http-mono/tree/main/workspaces/axios)           | [`@leyyo/http-axios`](https://www.npmjs.com/package/@leyyo/http-axios)           | sends through axios; the only package that installs it                         |
| [undici](https://github.com/leyyo-dev/http-mono/tree/main/workspaces/undici)         | [`@leyyo/http-undici`](https://www.npmjs.com/package/@leyyo/http-undici)         | sends through undici; the only package that installs it                        |
| [got](https://github.com/leyyo-dev/http-mono/tree/main/workspaces/got)               | [`@leyyo/http-got`](https://www.npmjs.com/package/@leyyo/http-got)               | sends through got; the only package that installs it                           |
| [ky](https://github.com/leyyo-dev/http-mono/tree/main/workspaces/ky)                 | [`@leyyo/http-ky`](https://www.npmjs.com/package/@leyyo/http-ky)                 | sends through ky; the only package that installs it                            |
| [superagent](https://github.com/leyyo-dev/http-mono/tree/main/workspaces/superagent) | [`@leyyo/http-superagent`](https://www.npmjs.com/package/@leyyo/http-superagent) | sends through superagent; the only package that installs it                    |
| [fetch](https://github.com/leyyo-dev/http-mono/tree/main/workspaces/fetch)           | [`@leyyo/http-fetch`](https://www.npmjs.com/package/@leyyo/http-fetch)           | sends through the `fetch` of Node.js, without a library                        |
| [node](https://github.com/leyyo-dev/http-mono/tree/main/workspaces/node)             | [`@leyyo/http-node`](https://www.npmjs.com/package/@leyyo/http-node)             | sends through `node:http` and `node:https`, without a library                  |

## Commands

| Command                    | What it does                                                                                                            |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `npm run check`            | typecheck, lint, format check, knip and the tests                                                                       |
| `npm run build`            | builds every workspace into its `dist/`; `prebuild` first compiles `base` and `fetch`, which `leyyo build` itself loads |
| `npm test`                 | runs the tests of every workspace                                                                                       |
| `npm run test:dist`        | runs the tests against the built `dist/` output                                                                         |
| `npm run fix`              | formats and fixes lint problems                                                                                         |
| `leyyo commit "<message>"` | commits, raising the version of every workspace if needed                                                               |
| `leyyo publish`            | pushes and publishes every workspace the registry lacks                                                                 |
