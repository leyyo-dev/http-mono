import { Injectable, logger, OnBootstrap, OnShutdown, packageGuard, provider } from '@leyyo/core';
import { HttpClientProvider } from './provider.ts';
import { httpClientMetrics, type MetricFactory } from './metrics.ts';
import { remoteEndpoints } from './remote-endpoints.ts';

/**
 * The package that serves the metrics. Held in a variable so neither TypeScript nor a bundler
 * needs it: the client uses only the shape it reads (`MetricFactory`), never the package's types
 * (the leyyo `prd.3.5` rule), so leyyo/http-mono builds and tests without leyyo/app-mono, whose
 * config client builds on this package. It stays an optional peer only so strict package managers
 * (pnpm, Yarn PnP) let this import find it.
 */
const INFRA_PACKAGE = '@leyyo/app-infra';

/** The part of `@leyyo/app-infra` the host reads. */
interface InfraModule {
  readonly metrics: MetricFactory;
}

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
    if (!packageGuard.has(INFRA_PACKAGE)) {
      return;
    }
    const infra = (await import(INFRA_PACKAGE)) as InfraModule;
    httpClientMetrics.attach(infra.metrics);
  }

  /**
   * Closes the agent of the provider, after the drain, when the requests are done. A close that
   * fails is a warning with the provider's name; the shutdown goes on.
   */
  @OnShutdown()
  async close(): Promise<void> {
    const sender = provider.find(HttpClientProvider);
    if (sender === undefined) {
      return;
    }
    try {
      await sender.close();
    } catch (e) {
      logger
        .named('leyyo.http.HttpClientHost')
        .warn('an http client provider failed to close', e, { provider: sender.label });
    }
  }
}
