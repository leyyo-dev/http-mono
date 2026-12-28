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

🟩 leyyo
🟩 monorepo

🟦 typescript

🟥 x-monorepo

# @leyyo/http-mono

Outgoing HTTP of the Leyyo platform for Node.js: the `http-client` area, `HttpClient` and its
errors (`@leyyo/http`), and the providers that send the requests through an HTTP library. The core
(`@leyyo/core`) lives in leyyo/common-mono and is installed from the registry. Each workspace
versions on its own.

| Workspace  | Folder                  | Package                  | What it is                                                                     |
| ---------- | ----------------------- | ------------------------ | ------------------------------------------------------------------------------ |
| base       | `workspaces/base`       | `@leyyo/http`            | the `http-client` area, `HttpClient`, its errors (`x-be-component`)            |
| testing    | `workspaces/testing`    | `@leyyo/http-testing`    | the shared provider and guard tests, on Vitest; a dev dependency of tests only |
| signers    | `workspaces/signers`    | `@leyyo/http-signers`    | request signers of cloud providers (Tencent, Azure, Alibaba, Huawei, AWS)      |
| axios      | `workspaces/axios`      | `@leyyo/http-axios`      | sends through axios; the only package that installs it                         |
| undici     | `workspaces/undici`     | `@leyyo/http-undici`     | sends through undici; the only package that installs it                        |
| got        | `workspaces/got`        | `@leyyo/http-got`        | sends through got; the only package that installs it                           |
| ky         | `workspaces/ky`         | `@leyyo/http-ky`         | sends through ky; the only package that installs it                            |
| superagent | `workspaces/superagent` | `@leyyo/http-superagent` | sends through superagent; the only package that installs it                    |
| fetch      | `workspaces/fetch`      | `@leyyo/http-fetch`      | sends through the `fetch` of Node.js, without a library                        |
| node       | `workspaces/node`       | `@leyyo/http-node`       | sends through `node:http` and `node:https`, without a library                  |

## Commands

| Command                    | What it does                                              |
| -------------------------- | --------------------------------------------------------- |
| `npm run check`            | typecheck, lint, format check, knip and the tests         |
| `npm run build`            | builds every workspace into its `dist/`                   |
| `npm test`                 | runs the tests of every workspace                         |
| `npm run test:dist`        | runs the tests against the built `dist/` output           |
| `npm run fix`              | formats and fixes lint problems                           |
| `leyyo commit "<message>"` | commits, raising the version of every workspace if needed |
| `leyyo publish`            | pushes and publishes every workspace the registry lacks   |
