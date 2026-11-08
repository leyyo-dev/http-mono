import { testResets } from '@leyyo/core';

/** A counter of `@leyyo/app-infra`, as far as the client uses it. */
interface MetricCounter {
  inc(labels: Readonly<Record<string, string>>, value?: number): void;
}

/** A histogram of `@leyyo/app-infra`, as far as the client uses it. */
interface MetricHistogram {
  observe(labels: Readonly<Record<string, string>>, value: number): void;
}

/** The part of `metrics` of `@leyyo/app-infra` the client needs. */
export interface MetricFactory {
  createCounter(config: {
    name: string;
    help: string;
    labelNames: readonly string[];
  }): MetricCounter;
  createHistogram(config: {
    name: string;
    help: string;
    labelNames: readonly string[];
  }): MetricHistogram;
}

/**
 * The Prometheus metrics of the outgoing requests. Nothing is measured until the host attaches
 * them, which it does only when the application has imported `@leyyo/app-infra`.
 */
export interface HttpClientMetrics {
  /** Creates the metrics once; later calls do nothing. */
  attach(factory: MetricFactory): void;
  /**
   * Counts a request and how long it took. `remote` is the name of the client (the `@Remote`
   * class), never its address; `status` is the status code, or `error` when no answer came.
   */
  requested(remote: string, method: string, status: string, seconds: number): void;
  /** Only for tests: forgets the metrics, so another factory can be attached. */
  $testReset(): void;
}

class HttpClientMetricsImpl implements HttpClientMetrics {
  private _requests: MetricCounter | undefined;
  private _duration: MetricHistogram | undefined;

  attach(factory: MetricFactory): void {
    if (this._requests !== undefined) {
      return;
    }
    this._requests = factory.createCounter({
      name: 'http_client_requests_total',
      help: 'Outgoing HTTP requests, by the status of their answer',
      labelNames: ['remote', 'method', 'status'],
    });
    this._duration = factory.createHistogram({
      name: 'http_client_request_duration_seconds',
      help: 'How long an outgoing HTTP request took until its answer or its failure',
      labelNames: ['remote', 'method'],
    });
  }

  requested(remote: string, method: string, status: string, seconds: number): void {
    this._requests?.inc({ remote, method, status });
    this._duration?.observe({ remote, method }, seconds);
  }

  $testReset(): void {
    this._requests = undefined;
    this._duration = undefined;
  }
}

/** The metrics of the outgoing requests of the process. */
export const httpClientMetrics: HttpClientMetrics = new HttpClientMetricsImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.http.metrics', () => {
  httpClientMetrics.$testReset();
});
