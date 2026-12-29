# Changelog

## 2.0.19 (2026-12-29)

http: an unsafe @Retry of a @Remote refused at the start (http-395), a body read late is whole (http-393), docs on the default provider

## 2.0.18 (2026-12-29)

The packages build with leyyo build again and check runs extract, files and lists again: an older leyyo doctor --fix had put the old scripts back

## 2.0.17 (2026-12-29)

@leyyo/http-node: the HTTP client over node:http, with no dependency

## 2.0.16 (2026-12-28)

missing texts; leyyo build and leyyo extract in place of the build chain and leyyo gen (cli-1087)

## 2.0.15 (2026-12-28)

Timeout, Duration and DurationLimits come from the core (common-2286); leyyo extract in the hints (cli-1087)

## 2.0.14 (2026-12-28)

the leyyo files stand in src/leyyo/ and names are FQN.of (fil.2); the system files are the ones every repository shares (tol.3.1); every lint rule of leyyo is on

## 2.0.13 (2026-12-25)

http: the token is renewed once and never used after a 401; time limits on the oidc helpers

## 2.0.12 (2026-12-17)

HEAD and OPTIONS calls from the remote; a HEAD over maxResponseBytes is read (http-333)

## 2.0.11 (2026-12-17)

Drop the body of 204/304 answers in the remote client, vitestConditions

## 2.0.10 (2026-12-16)

got keeps an error listener on a stream body; suite checks a break before the read (http-11)

## 2.0.9 (2026-12-14)

Mark the Node.js-only packages: the node-only keyword and the runtime line of the README (key.1.8)

## 2.0.8 (2026-12-11)

http: @Remote refuses a contract route with a partial path parameter (common-1289)

## 2.0.7 (2026-12-03)

http-testing, http-signers: peer range of @leyyo/http raised to the names they import
