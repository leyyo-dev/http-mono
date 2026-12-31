# Changelog

## 2.0.81 (2026-12-31)

OIDC token requests take form fields of the call, a token kept per set of values

## 2.0.80 (2026-12-30)

test: the hub tests run against MemoryHub of @leyyo/common-testing

## 2.0.79 (2026-12-29)

http: an unsafe @Retry of a @Remote refused at the start (http-395), a body read late is whole (http-393), docs on the default provider

## 2.0.78 (2026-12-29)

The packages build with leyyo build again and check runs extract, files and lists again: an older leyyo doctor --fix had put the old scripts back

## 2.0.77 (2026-12-29)

@leyyo/http-node: the HTTP client over node:http, with no dependency

## 2.0.76 (2026-12-28)

missing texts; leyyo build and leyyo extract in place of the build chain and leyyo gen (cli-1087)

## 2.0.75 (2026-12-28)

Timeout, Duration and DurationLimits come from the core (common-2286); leyyo extract in the hints (cli-1087)

## 2.0.74 (2026-12-28)

the leyyo files stand in src/leyyo/ and names are FQN.of (fil.2); the system files are the ones every repository shares (tol.3.1); every lint rule of leyyo is on

## 2.0.73 (2026-12-26)

The contract of a hook server, so a panel of any namespace serves /leyyo/hooks (http-t384, http-t385)

## 2.0.72 (2026-12-25)

http: a remote without a time limit or with a wrong address stops the start (http-t379, http-t380, http-t381; nvl-1076)

## 2.0.71 (2026-12-25)

http: a token the server grants again after a 401 is kept, not asked for by every call (http-t378)

## 2.0.70 (2026-12-25)

http: the token is renewed once and never used after a 401; time limits on the oidc helpers

## 2.0.68 (2026-12-23)

a hub attached late reads the endpoints again from the package's own registry (prd.11)

## 2.0.67 (2026-12-23)

Unbranded strips only the Format brands; a project's own brands stay (cli-884)

## 2.0.66 (2026-12-23)

http: a remote declared with remoteContract.of(Api) takes plain values where the contract has branded inputs (Unbranded), answers keep their brands (common-1338)

## 2.0.65 (2026-12-23)

http: a remote fills a wildcard (*path) part by part and checks a parameter's pattern before sending (server-41)

## 2.0.64 (2026-12-18)

Give back an error status with its body on request (http-10)

## 2.0.63 (2026-12-17)

HEAD and OPTIONS calls from the remote; a HEAD over maxResponseBytes is read (http-333)

## 2.0.62 (2026-12-17)

Give the circuit test its own id (http-t332)

## 2.0.61 (2026-12-17)

bodyMediaTypes in @Remote requests (entity-37)

## 2.0.60 (2026-12-17)

clientAuth post (client_secret_post) for the OIDC token providers

## 2.0.59 (2026-12-17)

Drop the body of 204/304 answers in the remote client, vitestConditions

## 2.0.58 (2026-12-16)

Remote calls run the middleware of the http-client context (http-8)

## 2.0.57 (2026-12-16)

README: literals for DTO classes and typescript-eslint (http-322)

## 2.0.56 (2026-12-14)

Name the external standards the code follows with @see tags (common-155)

## 2.0.55 (2026-12-13)

Answer the failure a request waited for when its retry meets an open circuit (nvl-t908)

## 2.0.54 (2026-12-11)

http: the 502 of an answer that breaks @Output names the fields it broke (common-1730)

## 2.0.53 (2026-12-11)

http: @Remote refuses a contract route with a partial path parameter (common-1289)

## 2.0.52 (2026-12-11)

http: bounded propagated fields in tests

## 2.0.51 (2026-12-11)

http: a request without a signal takes the call's signal

## 2.0.50 (2026-12-03)

http: a revived remote error keeps the duration of the call in reserved params, so it never travels when passed on
