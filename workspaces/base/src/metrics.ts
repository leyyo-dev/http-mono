import { metricFactory, testResets, type MetricCounter, type MetricHistogram } from '@leyyo/core';

/**
 * The Prometheus metrics of the outgoing requests, created through `metricFactory` of
 * `@leyyo/core` at their first use. Nothing is measured until the application plugs a metrics
 * package into the core.
 */
export interface HttpClientMetrics {
  /**
   * Counts a request and how long it took. `remote` is the name of the client (the `@Remote`
   * class), never its address; `status` is the status code, or `error` when no answer came.
   */
  requested(remote: string, method: string, status: string, seconds: number): void;
  /** Only for tests: forgets the metrics; they are created again at their first use. */
  $testReset(): void;
}

/** The metrics, once created. */
interface HttpClientMetricSet {
  readonly requests: MetricCounter;
  readonly duration: MetricHistogram;
}

class HttpClientMetricsImpl implements HttpClientMetrics {
  private _metrics: HttpClientMetricSet | undefined;

  requested(remote: string, method: string, status: string, seconds: number): void {
    const metrics = this._create();
    metrics.requests.inc({ remote, method, status });
    metrics.duration.observe({ remote, method }, seconds);
  }

  $testReset(): void {
    this._metrics = undefined;
  }

  /** Creates the metrics in `metricFactory` once. */
  private _create(): HttpClientMetricSet {
    this._metrics ??= {
      requests: metricFactory.createCounter({
        name: 'http_client_requests_total',
        help: 'Outgoing HTTP requests, by the status of their answer',
        labelNames: ['remote', 'method', 'status'],
      }),
      duration: metricFactory.createHistogram({
        name: 'http_client_request_duration_seconds',
        help: 'How long an outgoing HTTP request took until its answer or its failure',
        labelNames: ['remote', 'method'],
      }),
    };
    return this._metrics;
  }
}

/** The metrics of the outgoing requests of the process. */
export const httpClientMetrics: HttpClientMetrics = new HttpClientMetricsImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.http.metrics', () => {
  httpClientMetrics.$testReset();
});
