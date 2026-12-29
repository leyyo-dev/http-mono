# Use cases

The reasons behind the features of outgoing HTTP (`@leyyo/http` and its providers), written down
so the examples, the tutorials and the getting-started guide (Phase 6 of leyyo/common-mono's
`todo.md`) can tell the story behind each API. One section per feature: the situation, what a
NestJS team does today, what Leyyo offers, and why it is shaped this way.

## One HTTP client over seven providers (fetch provider 2026-11-09)

**Situation.** One team likes axios, another needs undici for its connection pool, a third already
has got with its own agent. Each service grows its own wrapper: its own timeout handling, its own
error mapping, its own way of adding the token. A developer who moves between services relearns
the client every time.

**In NestJS.** `@nestjs/axios` wraps axios only, and answers with rxjs Observables. A team that
wants undici, got or `fetch` writes the provider and the error mapping by hand, and nothing keeps
two services' clients alike.

**What Leyyo offers.** One `HttpClient` that the code calls, and a provider that sends its requests
through a library: `@leyyo/http-axios`, `-undici`, `-got`, `-ky`, `-superagent`, `-fetch` (the
`fetch` of Node.js, no library) or `-node` (`node:http` and `node:https`, no library). The provider is the only package that installs its library; the
library's own options are passed through its setup method.

```ts
import { UndiciProvider } from '@leyyo/http-undici';

UndiciProvider.create().undici({ connections: 50 }).client({ timeoutMs: 5000 }).attach();

const orders = new HttpClient({ name: 'orders', baseUrl: config.get(OrdersConfig).baseUrl });
const res = await orders.get<Order>(`/orders/${encodeURIComponent(orderId)}`, {
  query: { expand: 'lines' },
});
```

A value from a caller goes into the path encoded (`encodeURIComponent`), and a query only through
`query`: a path whose segments are `.` or `..` (also as `%2e`, also after a `\`), or that holds a
raw `?` or `#`, is refused as `BadRequestError` before anything is sent, so `orderId =
"../../iam-service/admin"` never reaches another service behind the gateway with the client's
token.

**What it brings.**

- Changing the library is one line at startup; no call site changes.
- URL building, query encoding, headers, body encoding, errors and durations are done once in
  `HttpClient`, so they are the same whatever sends the request.
- Every provider runs the same shared test suite (`httpClientSuite` of `@leyyo/http-testing`)
  against a local server, so "the same" is checked, not promised.
- Library options that `HttpClient` sets itself are dropped with a warning that names them
  (`ownOptions`), instead of silently fighting the client.
- A header a library cannot send (CR or LF in a value, a character past Latin-1, a name that is not
  a token) is `BadRequestError` (400) with every provider, checked after every header is in (the
  client's, the request's, the context's, the signer's) and before the circuit and the retry: axios
  no longer cleans it silently, the others no longer fail with a retryable network error, and a
  caller cannot open the circuit for every user by sending three of them. A library that still
  refuses a request before sending it gives `HttpClientRequestInvalidError` (500), never retried,
  never counted by the circuit.
- A path never leaves `baseUrl`: a `.` or `..` segment (percent-decoded), a raw `?` or `#`, or a
  resolved path outside the base path is `BadRequestError` (400), with nothing sent.

**Why it is shaped this way.** A provider only sends and maps its library's failures; everything
else is in the base, so an eighth provider is a small class (`HttpClientProvider` and
`HttpClientSetup`).

**http-u16** http-t38, http-t233, http-t201, http-t203, http-t232, http-t200, http-t79

**http-e235** http-t39, http-t202, http-t204

**http-e307** http-t289, http-t290, http-t291, http-t292, http-t300, http-t301, http-t302

**http-e308** http-t293, http-t298, http-t303, http-t182

## The same time and size limits with every library

**Situation.** "Timeout 5 seconds" means an idle socket for axios, the headers only for ky, and
the whole exchange for others. A server that streams a slow body, or a huge one, holds the caller
much longer, or fills its memory, depending on which library the service happens to use.

**In NestJS.** Whatever axios's `timeout` and `maxContentLength` mean; a stream that goes silent
has no limit unless the team adds one.

**What Leyyo offers.** `HttpClient` itself ends each try at `timeoutMs` (headers and body), reads
at most `maxResponseBytes` of an answer (10 MiB by default), and ends a stream that is silent for
`streamIdleTimeoutMs` (60 seconds by default). Each is set on the request, the client, the
provider or the environment (`HTTP_CLIENT_TIMEOUT_MS`, ...), in that order.

```ts
const files = new HttpClient({ baseUrl, timeoutMs: 3000, maxResponseBytes: 50 * 1024 * 1024 });

const answer = await files.stream('GET', `/exports/${id}`, { streamIdleTimeoutMs: 120_000 });
for await (const chunk of answer.body) { ... }
```

**What it brings.**

- A request without any timeout is a developer error at the call, not a hang in production.
- A too large answer fails as `HttpClientResponseTooLargeError` (502) without being read whole.
- A half-open connection under a stream ends as `HttpClientTimeoutError` instead of waiting
  forever; a stream body that nobody reads to the end frees its connection once it is collected.

**http-u17** http-t78, http-t102, http-t104, http-t106, http-t108

**http-e236** http-t105, http-t109, http-t110

**http-d237** http-t76, http-t103, http-t107

## No redirects, no credentials in the address, no token to another host

**Situation.** A service calls a partner with a bearer token. The partner (or someone in between)
answers with a redirect to another host, and the library follows it, with the token and the
correlation id. Or a developer writes `https://user:secret@host` into the base URL, and the secret
shows up in error logs and metric labels.

**In NestJS.** axios follows redirects by default; what it carries to the new host depends on the
library's version and options. A base URL is whatever string the team passes.

**What Leyyo offers.** No provider ever follows a redirect: a 3xx is the answer, with its
`location` header. A `baseUrl` with credentials is a developer error
(`leyyo.http.client.credentials-in-base-url`), and so is setting the correlation or the
`Authorization` header by hand (`leyyo.http.client.reserved-header`); they come from
`tokenProvider`, `basicAuth` and the context.

```ts
new HttpClient({
  baseUrl: config.get(DruidConfig).url,
  basicAuth: () => ({ user: config.get(DruidConfig).user, password: secrets.druidPassword() }),
  shouldSendCorrelationId: false,
});
```

**What it brings.**

- The token and the context never reach a host the client was not made for.
- Addresses in errors, logs and metrics carry no secret (and the `url` in an error's params has no
  query).
- A caller that wants to follow a redirect checks the target and sends it with a client of its
  own: a decision in the code, not a library default.

**http-u18** http-t77, http-t81, http-t88, http-t89

**http-e238** http-t72, http-t90

**http-d239** http-t74, http-t75, http-t91

## The call's context on every outgoing request

**Situation.** Service A handles a request and calls B and C. The logs of B and C must show the same
correlation id, B must get the caller's token, and fields such as the tenant must travel along.
Every outgoing call needs the same three headers, and forgetting one breaks the trace.

**In NestJS.** An axios interceptor written by hand, reading the id from nestjs-cls or
`AsyncLocalStorage`; third-party calls must remember to skip it.

**What Leyyo offers.** Every request adds the correlation header of the active context
(`correlation.toHeaders` of `@leyyo/core`), `Authorization: Bearer` from `tokenProvider`, and the
context fields marked `propagate` in the W3C `baggage` header. `shouldSendCorrelationId: false`
turns the context off for a third party, and `shouldPropagate` follows it unless given.

```ts
new HttpClient({
  baseUrl: config.get(OrdersConfig).baseUrl,
  tokenProvider: () => tokenCache.getToken(),
});
```

**What it brings.**

- Traces and logs connect across services without code at the call site.
- A third-party client sends neither the id nor the baggage with one flag.
- The token is asked for every try, so a retry after a refresh sends the new one.

**http-u19** http-t83, http-t86, http-t87

**http-e240** http-t84, http-t85

## Retries that are safe by default

**Situation.** A downstream service restarts and answers 503 for a few seconds. The client should
try again, but not a `POST` that may already have created an order, not all clients at the same
moment, and not sooner than the server's `Retry-After`.

**In NestJS.** axios-retry or rxjs `retry` in an interceptor, each with its own idea of which
methods and statuses are retried; jitter and `Retry-After` are extra code.

**What Leyyo offers.** `retry` on the client or the request tries again on a network failure, a
timeout, 502, 503 or 504, only for `GET`, `HEAD`, `PUT`, `DELETE` and `OPTIONS` by default. It
waits with full jitter (`@leyyo/util-retry`), honors `Retry-After` as it is, and gives every try its
own timeout and token.

```ts
const orders = new HttpClient({ baseUrl, timeoutMs: 3000, retry: { times: 2 } });
await orders.get('/orders/7'); // up to 3 tries
await orders.post('/orders', order, {
  headers: { 'Idempotency-Key': key },
  retry: { times: 2, methods: ['POST'] },
});
```

**What it brings.**

- Retrying a `POST` or `PATCH` without naming it is a developer error
  (`leyyo.http.client.unsafe-retry`; for a `@Retry` of a `@Remote` `leyyo.http.remote.unsafe-retry`
  at the start, every such route in one error), so it is always a decision, written next to its idempotency
  key.
- Clients that failed together do not try again together.
- A `Retry-After` longer than `maxDelayMs` ends the tries instead of holding the caller.
- One retry implementation for the client, `@Remote`, `@Retry` and the event streams' reconnects.

**http-u20** http-t93, http-t94, http-t96, http-t100

**http-e241** http-t97, http-t98

**http-d242** http-t95, http-t99

## A circuit breaker on a client or a `@Remote` (2026-11-18)

**Situation.** A downstream service is down for minutes. Every request waits for its timeout,
the retries multiply the load, and the caller's own requests pile up behind them.

**In NestJS.** opossum around each call, by hand; the HTTP module knows nothing of it.

**What Leyyo offers.** `circuit` on an `HttpClient` (and a `@Remote`, which passes it on) guards it
with a circuit of `@leyyo/util-circuit`: too many network failures, timeouts, 502, 503 or 504 open
it, and the next requests fail at once with `CircuitOpenError` (503) until a few trial requests
close it again.

```ts
const stock = new HttpClient({
  baseUrl,
  name: 'stock',
  timeoutMs: 3000,
  retry: { times: 2 },
  circuit: { failureRate: 0.5, windowSize: 20, openMs: 30_000 },
});
```

**What it brings.**

- A 4xx never counts: a wrong request does not cut the service off.
- Each try of a retry goes through the circuit, and an open circuit is never tried again.
- Clients of one `name` share one circuit in the process.

**http-u21** http-t101

## Errors from another service come back as their classes

**Situation.** Service B throws `EmailTakenError` with its params. Service A calls B and wants to
`catch` exactly that error, read its params, or let it pass to its own caller unchanged.

**In NestJS.** An `AxiosError` with a status and a body; the team writes a mapper from status and
message back to its own exceptions in every client.

**What Leyyo offers.** For an `internal` client (one with `service` or `tokenProvider`, a
`@Remote`, or `audience: 'internal'`), an error answer whose body is a Leyyo error
(`{ name, message, params }`) is revived as its registered class when that class has the answer's
status; otherwise, and always for an `external` client, it is the error class of the status
(`NotFoundError`). A 401 or 403 of the remote is `HttpClientUpstreamError` (502) unless the client
passes them on (`shouldPassAuthErrors`, on by default for an internal client): the remote refused
this service, not its caller. Failures without an answer have their own classes:
`HttpClientTimeoutError`, `HttpClientNetworkError`, `HttpClientCanceledError`,
`HttpClientBodyError`.

```ts
try {
  await users.post('/users', input);
} catch (e) {
  if (e instanceof EmailTakenError) { ... }
}
```

**What it brings.**

- `instanceof` works across services; no mapping table per client.
- A known class answered with another status (a `NotFoundError` body on a 409) is not trusted: the
  error is the class of the status (`ConflictError`), and the body stays in `sensitive`.
- The body of an error answer goes to `sensitive`, so it is not logged by default.
- Params from another service are cleaned of prototype keys (`__proto__`, `constructor`,
  `prototype`) at any depth before they reach an object.
- Every error carries `method`, `url`, `status`, `durationMs` and `durationKind`.
- A third party (a vendor API, a webhook) never chooses the class, the message or the status this
  service's caller sees: its errors are not revived, and its 401 cannot sign the caller out (it is
  a 502 to the caller). The `error` event of an event stream follows the same rules: revived only
  for an internal client, as a known class with a 4xx or 5xx status.
- An external client sends nothing of the call's context (the correlation id, `baggage`, the
  trace context `traceparent`, `Request-Timeout`, `Via`), so a vendor never learns the system's topology or the propagated
  fields; `shouldSendCorrelationId` and `shouldPropagate` turn them on where a third party wants
  them.

**http-u22** http-t80, http-t121, http-t122

**http-e243** http-t111, http-t278

**http-e309** http-t296, http-t297, http-t299, http-t305, http-t306

**http-e310** http-t294, http-t295, http-t304

## Calling a service through its contract: `@Remote`

**Situation.** Service A calls B's order API in ten places. A hand-written client repeats B's paths,
where each field goes (path, query, header, cookie, body, upload), the answer's type and the
errors, and drifts from B's controller.

**In NestJS.** `HttpModule` knows nothing about the controller of the other service; ts-rest or
nestia's generated SDK tie the two sides from outside Nest.

**What Leyyo offers.** `@Remote` on a class that extends B's `@HttpApi` contract (from
`@leyyo/common-http`) turns every route into a request. Fields go where their sources say, the
answer is cast to the route's `@Output` type, and `@Timeout`, `@Retry` and `@Duration` of a route
(or of the class, for all its routes) win over the client.

```ts
@Remote({ baseUrl: () => config.get(OrdersConfig).baseUrl, timeoutMs: 3000, tokenProvider })
export class OrderRemote extends OrderApi {
  @Timeout(10000)
  @Retry({ times: 2 })
  override one(input: OrderIdDto): Promise<OrderDto> {
    return contract(input);
  }
}

const order = await orders.one({ orderId: 7 }); // GET {baseUrl}/orders/7, an OrderDto
```

**What it brings.**

- No generated code and no second schema: the contract B serves is the client A calls.
- `@Throws` errors are revived by class; an answer that does not match `@Output` is
  `HttpClientBodyError`, not a silently wrong object.
- `baseUrl` may be a function, read at the first call, after the config is loaded.
- A path value `.` or `..` is refused (400) before it is sent, so a URL cannot step to another
  route of the host with the token.
- A route of `@Version(2)` names its version in `Accept` and `Content-Type`; a server without it
  answers 406 or 415, revived as `UnacceptableVersionError` / `UnsupportedVersionError`.

**http-u23** http-t169, http-t170, http-t171, http-t175, http-t180, http-t120

**http-e244** http-t174, http-t177, http-t193

**http-d245** http-t178, http-t182, http-t341, http-t342

## Plain values where a contract names a checked type: `remoteContract.of` (2026-12-23, todo common-1338)

**Situation.** B's contract types the rider of a rental as `Email`, a branded string: inside B it
proves the value passed the validator. Service A has a plain `string` (from its own database, a
message, a test) and calls B through the remote, so every call needs `rider as Email`: a cast that
claims a check nobody ran, written only to satisfy the compiler. B validates the body anyway.

**In NestJS.** DTO classes of class-validator carry no brand, so the question does not come up:
a field is `string` on both sides, and nothing in the types says a value was checked. With zod
(nestjs-zod, ts-rest) a client takes `z.input` and the handler gets `z.output`.

**What Leyyo offers.** `remoteContract.of(RentalApi)` types the contract for its callers: the
inputs of every route are `Unbranded<...>` (a primitive with the brand of a format of
`@leyyo/rule-types` is its plain primitive, deep), the outputs keep their brands, since the remote checks an answer against `@Output`. It is a type
only: the class is the contract itself, and the value goes out as written.

```ts
@Remote(RentalService)
export class RentalRemote extends remoteContract.of(RentalApi) {}

const rental = await rentals.rent({ bikeId: 'b-17', rider: 'ada@velo.example', hours: 2 });
const rider: Email = rental.rider;
```

**What it brings.**

- No `as Email` at the call: a cast says "checked" where nothing was, and hides a real mistake
  the day the field changes.
- Wrong values are still compile errors (a number for an email, a literal outside its union);
  only the proof of a check is not asked for, because the service makes that check.
- Inside B nothing changes: the controller still gets `NewRental` with its brands.
- Only formats are taken off (decided by the user, 2026-12-23, todo cli-884): an id of the
  project (`type BikeId = string & { readonly [bikeId]: true }`) says which thing a value names,
  not that it was checked, and B cannot see a rider's id passed as a bike's. So `rent({ bike:
'b-17' })` and `rent({ bike: riderId })` are compile errors at the caller, as they are inside B.

**http-u351** http-t343, http-t344, http-t345, http-t346, http-t347, http-t348, http-t353,
http-t354, http-t355, http-t356

## Event streams that reconnect, typed

**Situation.** Service A follows B's order feed over server-sent events. Connections break, pods
restart, proxies close idle lines. The client must connect again from the last event, without
hammering a server that is down, and read each event as a DTO.

**In NestJS.** The `eventsource` package, with reconnects, `Last-Event-ID` and parsing written by
hand; nothing ties the events to the server's types.

**What Leyyo offers.** An `@EventStream` route of a `@Remote` class returns an async iterable of its
`@Output` type. It connects again with `Last-Event-ID` after the server's `retry:` (taken between 1
and 60 seconds), up to the `@Retry` times in a row, doubling the wait for connections that break
within a minute. A `POST` or `PATCH` stream is never sent again unless its `@Retry` names the
method, since a reconnect would repeat what the request does.

```ts
for await (const order of orders.feed({})) {
  handle(order); // an OrderDto
}
```

**What it brings.**

- A server cannot make every client reconnect at once, and a half-open connection is a break, not
  a silent hang (`streamIdleTimeoutMs`).
- An `error` event is thrown as its revived error class.
- An event or line over 1 MiB fails without reconnecting; breaking off the loop ends the request.

**http-u24** http-t183, http-t184, http-t185, http-t190, http-t194

**http-e246** http-t186, http-t187, http-t192

## Service-to-service tokens: `oidcClientCredentials`

**Situation.** A service calls another with a machine token from the company's identity server. It
must discover the token endpoint, cache the token, refresh it before it expires, and not send a
storm of token requests when a hundred calls start at once.

**In NestJS.** openid-client or a hand-written token cache wired into an axios interceptor.

**What Leyyo offers.** `oidcClientCredentials(options)` is a `tokenProvider` for the OAuth 2.0
client-credentials grant: discovery from `{issuer}/.well-known/openid-configuration` (or a
`tokenUrl`), `client_secret_basic`, a cached token refreshed `earlyRefreshMs` before expiry, one
request shared by concurrent callers.

```ts
const registry = new HttpClient({
  name: 'registry',
  baseUrl: config.get(RegistryConfig).url,
  tokenProvider: oidcClientCredentials({
    issuer: config.get(RegistryConfig).issuer,
    clientId: config.get(RegistryConfig).clientId,
    clientSecret: config.get(RegistryConfig).clientSecret,
    scope: 'hooks',
  }),
});
```

**What it brings.**

- A discovered endpoint is trusted only when the document's `issuer` matches and the endpoint is on
  the issuer's origin or `tokenOrigins`; otherwise `OidcUntrustedDiscoveryError`, and the secret is
  never sent.
- `https` is required except on a local run or a loopback host.
- A refusal (`OidcTokenRefusedError`) is not retried; an unavailable endpoint is, like any call.
- A renewal that fails while the token is still valid fails no call; the token is used until it
  expires.

**Why it is shaped this way.** Only `client_secret_basic` is supported; a server that takes the
secret only in the body is not.

**http-u25** http-t146, http-t147, http-t148, http-t152

**http-e247** http-t149, http-t155, http-t158

**http-d248** http-t156, http-t157

## Calls on behalf of the user: `oidcTokenExchange`

**Situation.** A Velo customer reserves a bike; `orders` calls `stock` for them. `stock` accepts
only tokens for its own audience (`velo.stock`) and must know both who the customer is and that
`orders` acts for them. Passing the customer's token on as it is fails the audience check (and
would let any service replay it anywhere); the machine token of `orders` loses the customer.

**In NestJS.** No built-in support; teams write an interceptor that posts RFC 8693 by hand, or pass
the user's token on unchanged.

**What Leyyo offers.** `oidcTokenExchange({ issuer, clientId, clientSecret, audience,
actorToken })` exchanges the caller's token (`AUTH_TOKEN` of the call) for one meant for the
target, with `orders` in `act`. Per called service it is the `token` of its `@RemoteService`; a
service that takes no token (a third party) simply has none.

```ts
const machine = oidcClientCredentials({ issuer, clientId, clientSecret });

@RemoteService({
  baseUrl: () => config.get(StockConfig).baseUrl,
  token: oidcTokenExchange({
    issuer,
    clientId,
    clientSecret,
    audience: 'velo.stock',
    actorToken: machine,
  }),
})
export class StockService {}
```

**What it brings.**

- `stock` sees the customer as the caller and `orders` as `caller.actorId`; `@DenyDelegation`
  refuses routes that a service must not call for a user.
- Exchanged tokens are kept per caller (by a hash of the caller's token) until shortly before they
  expire, never shared between callers; concurrent calls of one caller make one request.
- A refused exchange fails the call (`OidcTokenRefusedError`); it never falls back to the
  machine token, which would drop the user.
- Work without a caller (a job) cannot use it by mistake: it is a developer error that names the
  fix, a client with its own token.

**Why it is shaped this way.** The token providers stay in `@leyyo/http` because they fetch the
token over HTTP; `@leyyo/util-remote` holds only their type (the user, 2026-11-19).

**http-u26** http-t161, http-t162, http-t163

**http-e249** http-t165

**http-d250** http-t164

## Signed requests for cloud APIs: `signer`

**Situation.** A service calls Tencent Cloud, AWS, Azure, Alibaba Cloud or Huawei Cloud directly.
Each wants its own signature over the method, the path, the query, some headers and the body, with
a fresh time and nonce, and the vendor SDK is heavy and brings its own HTTP client.

**What Leyyo offers.** `signer` on an `HttpClient` is called before every try with the method, the
URL with its query, the headers and the encoded body; the headers it gives are sent.
`@leyyo/http-signers` has signers for TC3, AWS SigV4, Azure HMAC, Alibaba Cloud, Huawei Cloud
AK/SK and Huawei WSSE, on `node:crypto` only, each checked against the provider's own example.

**Why.** Signing is the only part these APIs add; the limits, retries, errors and metrics stay
those of every client. Credentials are read on every request, so a rotated secret needs no new
client, and they never appear in an error.

**http-u27** http-t113, http-t114, http-t229, http-t214, http-t208, http-t221, http-t222

**http-e251** http-t115, http-t231, http-t213

**http-d252** http-t116, http-t216, http-t219

## Each called service defined once: `@RemoteService`

**Situation.** The `orders` service of Velo calls `catalog` from a contract client and from a
plain client in a job. Each one names the address, the token, the time limit and the circuit
again; a change of the token setup misses one of them, and the two clients count failures in two
circuits, so the job keeps calling a service the remote already gave up on.

**In NestJS.** The address and the token live in an `HttpModule.register` per module or in an
axios interceptor; a circuit breaker (opossum) is wired by hand around each client. Nothing ties
them to one service.

**What Leyyo offers.** The service is written once, on an empty class, with `@RemoteService` of
`@leyyo/util-remote`; every client refers to the class.

```ts
@RemoteService({
  baseUrl: () => config.get(CatalogConfig).baseUrl,
  remote: 'catalog-service',
  token: oidcClientCredentials({ issuer, clientId, clientSecret, audience: 'velo.catalog' }),
  timeoutMs: 3000,
  retry: { times: 2 },
  circuit: { failureRate: 0.5 },
})
export class CatalogService {}

@Remote(CatalogService)
export class CatalogRemote extends CatalogApi {}

const catalog = new HttpClient({ service: CatalogService });
```

**What it brings.**

- One circuit per service, named after the FQN of the class (`velo.catalog.CatalogService`),
  whatever client calls it.
- One token setup per service, and a different one per service; a service without `token` gets
  none, as a third party should.
- A client's own options win over the service's; its own `basicAuth` or `tokenProvider` drops the
  service's token.
- The definition is transport-free: the gRPC client takes it too (todo [20] of leyyo/grpc-mono).

**Why it is shaped this way.** The definition lives in util-mono, not in `@leyyo/http` or the
core (the user, 2026-11-19): HTTP and gRPC call the same services, and the core stays slim. The
token providers stay with the transport that fetches the token (`oidcClientCredentials` here).

**http-u28** http-t195, http-t196, http-t197

**http-d253** http-t198, http-t199

## Slow calls marked and measured

**Situation.** A downstream call usually takes 50 ms. Some days it takes two seconds and the team
only learns it from users. They want slow calls marked where they happen and counted per target.

**In NestJS.** An axios interceptor that times requests, plus nestjs-prometheus metrics written by
hand.

**What Leyyo offers.** `durationLimits: { expectedMs, warnMs, errorMs }` on a client (or `@Duration` on a
route) classifies every answer as `expected`, `info`, `warn` or `error`; the duration and its kind are in
the answer's headers (`DURATION_HEADER_KEY`, `DURATION_KIND_HEADER_KEY`) and in the params of every
error. The kind writes no log: a caller that wants a slow call logged reads the header, and an
error carries the kind to wherever it is logged. `httpClientMetrics` counts
`http_client_requests_total` and `http_client_request_duration_seconds` by `remote`, `method` and
`status`.

**What it brings.**

- The same measurement whatever library sends the request.
- `remote` is the client's name, never its address, so the labels stay bounded.
- Metrics show once `@leyyo/app-infra` is imported; `@leyyo/http` never depends on it.

**http-u29** http-t175, http-t168

**http-d280** http-t279

## Client call endpoints reported to the hub

**Situation.** An architect wants a map of which service calls which route of which other service,
without reading every code base.

**In NestJS.** Nothing; teams use tracing after the fact.

**What Leyyo offers.** The routes of every `@Remote` class are reported on the hub:
`http.endpoint-declared` at bootstrap and `http.endpoint-observed` at the first call of each route,
with the path the other service serves (`/order-service/orders/:orderId`) and the service it calls
(`@Remote({ baseUrl, remote: 'order-service' })`, else the first path segment of `baseUrl`). A hub
attached after the bootstrap reads the declared remotes again from their classes; without a hub
nothing is kept (2026-12-23).

**What it brings.**

- The central application matches each client route with the server's own report: declared calls
  and calls that really happened.
- Calls made with a bare `HttpClient` have no template and are not reported, so the map has no
  noise of raw URLs.

**http-u30** http-t123, http-t124, http-t125

**http-e254** http-t126

## Hooks over HTTP: `httpHookTransport`

**Situation.** A library tells a central application what its instances do (a connection opened, a
job ran), and some environments have no broker, only HTTP.

**In NestJS.** Nothing of the kind; a team would write its own polling client.

**What Leyyo offers.** `httpHookTransport(client)` carries hooks over an `HttpClient`: `send`
posts an event, `request` asks and revives a refusal as its error class, and `consume` polls in
`shared` mode (each item to one instance of the service) or `broadcast` mode (every instance).

```ts
sqls.hook(httpHookTransport(registry), { digestKey });
```

**What it brings.**

- The hub protocol works without a broker.
- A stuck handler never holds the shutdown (`stopTimeoutMs`), and a failed poll is logged and
  polling goes on.

**Why it is shaped this way.** The protocol has no acknowledgement, so `shared` delivery is at
most once per group; a failing handler is tried again `handlerRetries` times and then logged as
lost.

**http-u31** http-t127, http-t128, http-t130, http-t134, http-t135, http-t137

**http-e255** http-t138, http-t139, http-t141

## Tests without the network

**Situation.** A service's tests call other services. Mocking axios per test is brittle and ties
the tests to the library.

**In NestJS.** `jest.mock` of axios, or nock, or overriding `HttpService` in the testing module.

**What Leyyo offers.** `MemoryHttpClientProvider` (`@leyyo/http/testing`) sends every request to a function, and the test
kit (`@leyyo/test`, `remote: true`) points it at its in-memory server, so a service's remotes call
the service itself. `FakeHttpClientProvider` of `@leyyo/http/testing` records every request in
`sent` and answers from `replies`.

```ts
const fake = FakeHttpClientProvider.create().client({ timeoutMs: 1000 }).attach();
fake.replies = [FakeHttpClientProvider.reply(201, { id: 1 })];
```

**What it brings.**

- Tests do not depend on the library the provider uses.
- A handler may answer a body as chunks, so streams are tested too.

**http-u32** http-t166

**http-d256** http-t167

## Request hooks as middleware (planned, todo [8])

**Situation.** A team wants to log, sign or rewrite every outgoing request in one place.

**In NestJS.** axios interceptors, for axios only.

**What Leyyo plans.** The hooks of the old `@leyyo/client` (`@OnHttpRequest`, `@OnHttpSuccess`,
`@OnHttpError`) as middleware of the `http-client` context, so they run the same with every
provider. Not available yet.

**What it will bring.**

- One middleware model for incoming and outgoing calls.

**http-u33**

## Signed requests and raw answers (2026-12-18, todo http-10)

**Situation.** Database drivers over HTTP (ArcadeDB, Amazon Neptune) need what a service client
does not: an AWS SigV4 signature or another `Authorization` scheme, and the database's own error
answer instead of an `HttpError`.

**In NestJS.** aws4 in an axios interceptor, and `validateStatus` to read error bodies.

**What Leyyo offers.** `signer` of `HttpClient` signs every try with the scheme of the target
(`awsSigV4Signer` and the others of `@leyyo/http-signers`), and `shouldReturnErrorStatus` (of the
client or of one request) gives back an error status with its body as an `HttpResponse` instead
of throwing its `HttpError`, so a driver maps the database's own answer. A 502, 503 or 504 is
still tried again and counted by the circuit first; a failure without an answer still throws.

**What it brings.**

- The drivers get the same limits, metrics, retries, circuits and providers as every other client.
- No `validateStatus` per library: one option, the same with every provider.

**http-u34** http-t113, http-t114, http-t115, http-t116, http-t338, http-t339, http-t340

## At parity with NestJS

Some features work about as well in Nest, natively or with a well-known package, and need no story
of their own:

- Query encoding, JSON and text bodies, multipart uploads and the options of `HttpModule`.
- Clients by name (`httpClients.get('panel')`) and Nest's `HttpModule.register` per module.
- Streaming uploads and downloads, as axios and undici do.
- API keys as a client header (`headers: { 'Api-Key': key }`).
- Closing the provider's own pool (the undici `Agent`) at shutdown (`HttpClientHost`), as Nest's
  `onModuleDestroy`.

**http-u35** http-t82, http-t171, http-t117, http-t234

**http-e257** http-t112, http-t119

**http-d258** http-t118
