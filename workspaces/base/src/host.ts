import { Injectable, logger, OnBootstrap, OnShutdown, OnVerify, provider } from '@leyyo/core';
import { HttpClientProvider } from './provider.ts';
import { remoteEndpoints } from './remote-endpoints.ts';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('HttpClientHost'));

/**
 * Puts the HTTP clients into the lifecycle: at bootstrap the routes of the remotes go up as client
 * call endpoints, at the end of the start each remote is checked, and at shutdown the provider
 * closes what it opened (`HttpClientProvider.close`).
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
   * Checks the remotes after every ready hook, when the config and the provider are there: a wrong
   * one stops the start instead of failing at each call.
   * @throws {DeveloperError} `leyyo.http.remote.unsafe-retry`, `leyyo.http.remote.missing-timeout`
   * and the errors of a client's options; a `MultipleError` of them when there are several.
   */
  @OnVerify()
  verify(): Promise<void> {
    remoteEndpoints.verify();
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
