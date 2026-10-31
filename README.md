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
(`@leyyo/core`) lives in leyyo/common-mono and is installed from the registry. All workspaces
share one version.

| Workspace | Folder             | Package             | What it is                                                          |
| --------- | ------------------ | ------------------- | ------------------------------------------------------------------- |
| base      | `workspaces/base`  | `@leyyo/http`       | the `http-client` area, `HttpClient`, its errors (`x-be-component`) |
| axios     | `workspaces/axios` | `@leyyo/http-axios` | sends through axios; the only package that installs it              |

The other providers (undici, got, ky, superagent, node-fetch) come later; see `docs/todo.md`.

## Commands

| Command                     | What it does                                              |
| --------------------------- | --------------------------------------------------------- |
| `npm run check`             | typecheck, lint, format check, knip and the tests         |
| `npm run build`             | builds every workspace into its `dist/`                   |
| `npm test`                  | runs the tests of every workspace                         |
| `npm run test:dist`         | runs the tests against the built `dist/` output           |
| `npm run fix`               | formats and fixes lint problems                           |
| `npm run version:bump`      | raises the version of every workspace (the last number)   |
| `npm run publish:verdaccio` | publishes every workspace that is not in the registry yet |
