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
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 http
🟩 http-client
🟩 rest

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/http

The `http-client` area of the Leyyo platform for Node.js: `HttpClient`, one per target service,
its errors and the base of the providers that send its requests. An application attaches one
provider (`@leyyo/http-axios`) and creates the clients.

```ts
import { AxiosProvider } from '@leyyo/http-axios';

AxiosProvider.create().client({ timeoutMs: 5000 }).attach();
```

```ts
import { config, Injectable } from '@leyyo/core';
import { HttpClient } from '@leyyo/http';

@Injectable()
export class OrdersClient {
  readonly http = new HttpClient({
    baseUrl: config.get(OrdersConfig).baseUrl,
    timeoutMs: config.get(OrdersConfig).timeoutMs,
    tokenProvider: () => tokenCache.getToken(),
    durationThreshold: { warnMs: 300, errorMs: 2000 },
  });
}

const res = await orders.http.get<Order>(`/orders/${orderId}`, { query: { expand: 'lines' } });
res.status; // 200
res.body; // the parsed JSON
```

## Requests

- `get`, `head`, `delete` take a path and options; `post`, `put`, `patch` a path, a body and
  options; `request(method, path, options)` is behind all of them. The path is below `baseUrl`.
- `query`: lists repeat their name (`?status=a&status=b`), `undefined` and `null` are left out.
- `body`: objects go as JSON, a string as text, a `Uint8Array` as it is.
- `timeoutMs` of the request, else of the client, else of the provider (`.client({ timeoutMs })`);
  without any, the request is a developer error.
- The client adds `Correlation-Id` (the active context's; `shouldSendCorrelationId: false` for a
  third party) and `Authorization: Bearer` from `tokenProvider` (`shouldSendToken: false` for a
  third party). Setting these headers by hand is a developer error.
- Answers are read by their content type: JSON parsed, text as a string, bytes otherwise; an empty
  body is `undefined`. Headers are lowercase, with `DURATION_HEADER_KEY` and
  `DURATION_KIND_HEADER_KEY` (`expected`, `warn`, `error` against `durationThreshold`) added.

## Errors

| Case                                             | Error                                                      |
| ------------------------------------------------ | ---------------------------------------------------------- |
| error status, the service answered a known error | that error, revived (`EmailTakenError`)                    |
| error status otherwise                           | the class of the status of `@leyyo/core` (`NotFoundError`) |
| no answer within the timeout                     | `HttpClientTimeoutError` (504)                             |
| the server cannot be reached                     | `HttpClientNetworkError` (502)                             |
| the signal canceled the request                  | `HttpClientCanceledError` (no status, not a failure)       |
| the body does not match its content type         | `HttpClientBodyError` (502)                                |

Params carry `method`, `url` (without the query), `status`, `durationMs` and `durationKind`; the
body of an error answer goes to `sensitive`.

## Writing a provider

Extend `HttpClientProvider` and its setup `HttpClientSetup` (the leyyo `prv` rule): `send(request)`
gets the full URL, the headers, the encoded body, the timeout and the signal, answers every status
as `{ status, headers, body }` and throws only the timeout, network and canceled errors. Run the
shared tests in the provider's own tests:

```ts
import { httpClientSuite } from '@leyyo/http/testing';

httpClientSuite(1, (client) => MyProvider.create().client(client).attach());
```
