import { Injectable, OnBootstrap, packageGuard } from '@leyyo/core';
import { httpClientMetrics } from './metrics.ts';

/**
 * Puts the HTTP clients into the lifecycle: when the application has imported `@leyyo/app-infra`,
 * `httpClientMetrics` measures the outgoing requests from bootstrap on. Joins the application when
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
    if (!packageGuard.has('@leyyo/app-infra')) {
      return;
    }
    const infra = await import('@leyyo/app-infra');
    httpClientMetrics.attach(infra.metrics);
  }
}
