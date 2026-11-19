import { Injectable, logger, OnBootstrap, OnShutdown, provider } from '@leyyo/core';
import { HttpClientProvider } from './provider.ts';
import { remoteEndpoints } from './remote-endpoints.ts';

const log = logger.named('leyyo.http.HttpClientHost');

/**
 * Puts the HTTP clients into the lifecycle: at bootstrap the routes of the remotes go up as client
 * call endpoints; at shutdown the provider closes what it opened (`HttpClientProvider.close`).
 * The metrics of the outgoing requests (`httpClientMetrics`) need no host: they are created
 * through `metricFactory` of `@leyyo/core`. Joins the application when the package is imported;
 * never call it yourself.
 */
@Injectable()
export class HttpClientHost {
  /** Declares the routes of the remotes as client call endpoints, now that the config is loaded. */
  @OnBootstrap()
  attach(): Promise<void> {
    remoteEndpoints.declareAll();
    return Promise.resolve();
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
      log.warn('an http client provider failed to close', e, { provider: sender.label });
    }
  }
}
