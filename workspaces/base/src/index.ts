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
  type QueryValue,
  type TokenProvider,
} from './client.ts';
export {
  Duration,
  Remote,
  Retry,
  Timeout,
  type RemoteOptions,
  type RetryOptions,
} from './remote.ts';
export {
  HttpClientBodyError,
  HttpClientCanceledError,
  HttpClientNetworkError,
  HttpClientTimeoutError,
} from './errors.ts';
export { HttpClientHost } from './host.ts';
export { httpClientMetrics, type HttpClientMetrics, type MetricFactory } from './metrics.ts';
export {
  HttpClientProvider,
  HttpClientSetup,
  type DurationThreshold,
  type HttpClientOptions,
  type HttpClientReply,
  type HttpClientRequest,
  type HttpClientSetupOptions,
  type HttpMethod,
} from './provider.ts';
