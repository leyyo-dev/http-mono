import './leyyo/guard.ts';
import './literals.ts';

export {
  DURATION_HEADER_KEY,
  DURATION_KIND_HEADER_KEY,
  HttpClient,
  type BasicAuthProvider,
  type BasicCredentials,
  type HttpBodilessOptions,
  type HttpClientConfig,
  type HttpRequestOptions,
  type HttpResponse,
  type HttpStreamResponse,
  type QueryValue,
  type RequestSigner,
  type SignableRequest,
  type TokenProvider,
} from './client.ts';
export { HttpClientDefaultConfig } from './config/http-client-default.config.ts';
export { DurationKindItems, type DurationKind } from './duration-kind.ts';
export { HttpAudienceItems, type HttpAudience } from './http-audience.ts';
export { OidcClientAuthItems, type OidcClientAuth } from './oidc-client-auth.ts';
export type { RefusableTokenProvider, TokenCall } from './refusable-token-provider.ts';
export { HttpMethodItems, type HttpMethod } from './http-method.ts';
export { httpClients, type HttpClients } from './clients.ts';
export { Duration, Remote, Retry, Timeout, type RemoteOptions } from './remote.ts';
export {
  remoteContract,
  type RemoteCalls,
  type RemoteContract,
  type RemoteContractClass,
} from './remote-contract.ts';
// One definition, in the package that declares the brand of a format (cli-884).
export type { Unbranded } from '@leyyo/rule-types';
export type { RetryOptions } from './retry.ts';
export { HttpClientAddressRefusedError } from './errors/http-client-address-refused.error.ts';
export { HttpClientInsecureAddressError } from './errors/http-client-insecure-address.error.ts';
export { HttpClientBodyError } from './errors/http-client-body.error.ts';
export { HttpClientCanceledError } from './errors/http-client-canceled.error.ts';
export { HttpClientNetworkError } from './errors/http-client-network.error.ts';
export { HttpClientRequestInvalidError } from './errors/http-client-request-invalid.error.ts';
export { HttpClientResponseTooLargeError } from './errors/http-client-response-too-large.error.ts';
export { HttpClientTimeoutError } from './errors/http-client-timeout.error.ts';
export { HttpClientUpstreamError } from './errors/http-client-upstream.error.ts';
export { OidcAnswerError } from './errors/oidc-answer.error.ts';
export { OidcTokenRefusedError } from './errors/oidc-token-refused.error.ts';
export { OidcUntrustedDiscoveryError } from './errors/oidc-untrusted-discovery.error.ts';
export { HookAckInput, HookMessageInput, HookPollInput, HookServerApi } from './hook-server-api.ts';
export {
  httpHookTransport,
  type HookAckRequest,
  type HookPollResponse,
  type HttpHookTransportOptions,
} from './hook-transport.ts';
export {
  oidcClientCredentials,
  type OidcClientCredentialsOptions,
} from './oidc-client-credentials.ts';
export { oidcTokenExchange, type OidcTokenExchangeOptions } from './oidc-token-exchange.ts';
export { addressGuard, type AddressGuard, type AddressGuardOptions } from './address-guard.ts';
export { HttpClientHost } from './host.ts';
export { httpClientMetrics, type HttpClientMetrics } from './metrics.ts';
export {
  DEFAULT_MAX_RESPONSE_BYTES,
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  HttpClientProvider,
  HttpClientSetup,
  type DurationThreshold,
  type FailureKind,
  type HttpClientOptions,
  type HttpClientReply,
  type HttpClientRequest,
  type HttpClientSetupOptions,
  type HttpClientStreamLimit,
  type HttpClientStreamReply,
} from './provider.ts';
