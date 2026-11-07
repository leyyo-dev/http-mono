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
- The client adds the correlation header of `@leyyo/core` (`correlation.toHeaders`: the active
  context's id under `Correlation-Id`, renamed with `CORRELATION_HEADER`, none with
  `CORRELATION=off`; `shouldSendCorrelationId: false` for a third party) and
  `Authorization: Bearer` from `tokenProvider` (`shouldSendToken: false` for a third party).
  Setting these headers by hand is a developer error; with the correlation header off, its old
  name is an ordinary header.
- `basicAuth` sends `Authorization: Basic` (base64 of `user:password` in UTF-8) for a third party
  that wants it, such as Apache Druid or Apache Pinot: `{ user, password }`, or a function called
  for every request, so a secret is read late (`undefined` sends none). A client has
  `tokenProvider` or `basicAuth`, never both (a developer error); `shouldSendToken: false` on the
  client or the request leaves either out.
  ```ts
  new HttpClient({
    baseUrl: config.get(DruidConfig).url,
    basicAuth: () => ({ user: config.get(DruidConfig).user, password: secrets.druidPassword() }),
    shouldSendCorrelationId: false,
  });
  ```
- The context fields marked `propagate` go in the W3C `baggage` header (`propagation` of
  `@leyyo/core`), after the request's own entries; `shouldPropagate` turns it on or off and follows
  `shouldSendCorrelationId` when it is not given, so a third-party client sends neither.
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

## Remote services

A service that has a contract (`@HttpApi` of `@leyyo/common-http`) is called through it, the
reverse of a controller: `@Remote` makes a class that extends the contract send every route as a
request and answer its `@Output` type. The server (`@leyyo/server`) serves the same contract.

```ts
import { config } from '@leyyo/core';
import { contract } from '@leyyo/common-http';
import { Remote, Retry, Timeout } from '@leyyo/http';

@Remote({ baseUrl: () => config.get(OrdersConfig).baseUrl, timeoutMs: 3000, tokenProvider })
export class OrderRemote extends OrderApi {
  // Written again only to decorate it; it still goes out.
  @Timeout(10000)
  @Retry({ times: 2 })
  override one(input: OrderIdDto): Promise<OrderDto> {
    return contract(input);
  }
}

// Injectable: @Inject(OrderRemote) accessor orders!: OrderRemote;
const order = await orders.one({ orderId: 7 }); // GET {baseUrl}/orders/7, an OrderDto
```

- Fields go where their sources say (`sourcesOf`): path, query, headers, a JSON body, and a
  multipart form when the input has `@Upload` fields. `@Cookie` fields go together as one `Cookie`
  header (`name=value; ...`, values URL-encoded); a route that also has a `@Header('Cookie')`
  field is a developer error (`leyyo.http.remote.cookie-header`).
- The answer is cast to the route's `@Output` type (`HttpList` for lists); an answer that does
  not match is `HttpClientBodyError`. Errors are those of `HttpClient`, the `@Throws` classes
  revived.
- `baseUrl` may be a function, read on the first call, after the config is loaded.
- `@Timeout(ms)` and `@Duration({ warnMs, errorMs })` of a route win over the client.
  `@Retry({ times, delayMs })` tries a `GET`, `PUT` or `DELETE` again on 502, 503, 504, a timeout
  or a network failure, waiting `delayMs` (100 ms) doubled every time; on `POST` and `PATCH` it
  is a developer error.
- A route the class really writes (not `return contract(input)`) runs as it is.

## Metrics

When the application has imported `@leyyo/app-infra`, `HttpClientHost` attaches
`httpClientMetrics` at bootstrap, and every request of every `HttpClient` (whatever the provider)
is measured on the metrics endpoint:

| Metric                                 | Labels                       |
| -------------------------------------- | ---------------------------- |
| `http_client_requests_total`           | `remote`, `method`, `status` |
| `http_client_request_duration_seconds` | `remote`, `method`           |

`remote` is the client's `name`: the class name of a `@Remote` (`OrderRemote`), the `name` of an
`HttpClient`'s config, or `default`; never the address. `status` is the status code (`200`, `404`,
...), or `error` when no answer came (timeout, network failure, canceled). The duration runs until
the answer or the failure, without the retries' waits. Without `@leyyo/app-infra` nothing is
measured.
