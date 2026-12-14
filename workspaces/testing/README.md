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

   ░██                        ░██   ░██
   ░██                        ░██
░████████░███████  ░███████░████████░██░████████  ░████████
   ░██  ░██    ░██░██         ░██   ░██░██    ░██░██    ░██
   ░██  ░█████████ ░███████   ░██   ░██░██    ░██░██    ░██
   ░██  ░██              ░██  ░██   ░██░██    ░██░██   ░███
    ░████░███████  ░███████    ░████░██░██    ░██ ░█████░██
                                                        ░██
                                                  ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 http
🟩 testing
🟩 stable
🟩 node-only

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

Runtime: Node.js only (test tooling).

# @leyyo/http-testing

The shared tests of the http packages, on Vitest: every provider runs `httpClientSuite` from its
own test file, and every package of the repository runs `guardSuite` on its package guard, so all
of them keep the same behaviour.

```bash
npm install --save-dev vitest @leyyo/http-testing
```

```ts
import { httpClientSuite, guardSuite } from '@leyyo/http-testing';

httpClientSuite(1, (client) => AxiosProvider.create().client(client).attach());
guardSuite(3, '@leyyo/http-axios', () => import('@leyyo/http-axios'));
```

It is a test package: a dev dependency of tests only, never a dependency of production code, so
an application installed with `npm ci --omit=dev` carries neither it nor Vitest. The fakes that
need no Vitest (memory drivers and helpers) stay in `@leyyo/http/testing`.

## Exports

- `httpClientSuite`: the shared tests of an `HttpClient` provider.
- `guardSuite`: the guard tests of a package: it is registered once, and loading a second copy fails with `leyyo.core.package.duplicate`.

Types:

- `HttpClientSuiteOptions`: what a provider can do that the suite checks.
