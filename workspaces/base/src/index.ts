// @leyyo/core first: it loads the Symbol.metadata polyfill the decorators below need.
import { packageGuard } from '@leyyo/core';

packageGuard.register('@leyyo/http', import.meta.url);

export {
  DURATION_HEADER_KEY,
  DURATION_KIND_HEADER_KEY,
  HttpClient,
  type BasicAuthProvider,
  type BasicCredentials,
  type DurationKind,
  type HttpBodilessOptions,
  type HttpClientConfig,
  type HttpRequestOptions,
  type HttpResponse,
  type HttpStreamResponse,
  type QueryValue,
  type TokenProvider,
} from './client.ts';
export { httpClients, type HttpClients } from './clients.ts';
export { Duration, Remote, Retry, Timeout, type RemoteOptions } from './remote.ts';
export type { RetryOptions } from './retry.ts';
export {
  HttpClientBodyError,
  HttpClientCanceledError,
  HttpClientNetworkError,
  HttpClientTimeoutError,
  OidcAnswerError,
  OidcTokenRefusedError,
} from './errors.ts';
export {
  httpHookTransport,
  type HookPollResponse,
  type HttpHookTransportOptions,
} from './hook-transport.ts';
export {
  oidcClientCredentials,
  type OidcClientCredentialsOptions,
} from './oidc-client-credentials.ts';
export { HttpClientHost } from './host.ts';
export {
  MemoryHttpClientProvider,
  MemoryHttpClientSetup,
  type MemoryHttpClientHandler,
  type MemoryHttpClientReply,
  type MemoryHttpClientSetupOptions,
} from './memory.ts';
export { httpClientMetrics, type HttpClientMetrics, type MetricFactory } from './metrics.ts';
export {
  HttpClientProvider,
  HttpClientSetup,
  type DurationThreshold,
  type HttpClientOptions,
  type HttpClientReply,
  type HttpClientRequest,
  type HttpClientSetupOptions,
  type HttpClientStreamLimit,
  type HttpClientStreamReply,
  type HttpMethod,
} from './provider.ts';
