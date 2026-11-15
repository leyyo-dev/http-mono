import { Injectable, OnBootstrap, OnShutdown, packageGuard, provider } from '@leyyo/core';
import { HttpClientProvider } from './provider.ts';
import { httpClientMetrics } from './metrics.ts';
import { remoteEndpoints } from './remote-endpoints.ts';

/**
 * Puts the HTTP clients into the lifecycle: when the application has imported `@leyyo/app-infra`,
 * `httpClientMetrics` measures the outgoing requests from bootstrap on; at shutdown the provider
 * closes what it opened (`HttpClientProvider.close`). Joins the application when
 * the package is imported; never call it yourself.
 */
@Injectable()
export class HttpClientHost {
  /**
   * Attaches the metrics of `httpClientMetrics` when the application has imported
   * `@leyyo/app-infra`; it is never loaded from here, so an application without it measures
   * nothing.
   */
  @OnBootstrap()
  async attach(): Promise<void> {
    // The routes of the remotes go up as client call endpoints, now that the config is loaded.
    remoteEndpoints.declareAll();
    if (!packageGuard.has('@leyyo/app-infra')) {
      return;
    }
    const infra = await import('@leyyo/app-infra');
    httpClientMetrics.attach(infra.metrics);
  }

  /** Closes the agent of the provider, after the drain, when the requests are done. */
  @OnShutdown()
  async close(): Promise<void> {
    await provider.find(HttpClientProvider)?.close();
  }
}
