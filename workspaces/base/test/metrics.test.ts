import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, Output, provider } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { contract, Get, HttpApi } from '@leyyo/common-http';
import {
  HttpClient,
  httpClientMetrics,
  HttpClientNetworkError,
  Remote,
  type MetricFactory,
} from '@leyyo/http';
import { FakeHttpClientProvider } from '@leyyo/http/testing';

/**
 * A metric factory in the shape of `metrics` of `@leyyo/app-infra`, which the client never imports:
 * it keeps every count and observation as a line of the Prometheus text format.
 */
class RecordingMetrics implements MetricFactory {
  private readonly _values = new Map<string, number>();

  createCounter(config: { name: string }): {
    inc(labels: Record<string, string>, value?: number): void;
  } {
    return {
      inc: (labels, value = 1) => {
        this._add(config.name, labels, value);
      },
    };
  }

  createHistogram(config: { name: string }): {
    observe(labels: Record<string, string>, value: number): void;
  } {
    return {
      observe: (labels) => {
        this._add(`${config.name}_count`, labels, 1);
      },
    };
  }

  /** The lines of every metric, `name{labels} value`. */
  render(): string {
    return [...this._values].map(([key, value]) => `${key} ${String(value)}`).join('\n');
  }

  private _add(name: string, labels: Record<string, string>, value: number): void {
    const text = Object.entries(labels)
      .map(([k, v]) => `${k}="${v}"`)
      .join(',');
    const key = `${name}{${text}}`;
    this._values.set(key, (this._values.get(key) ?? 0) + value);
  }
}

@HttpApi('/stock')
class StockApi {
  @Get('/count')
  @Output('integer | undefined')
  count(): Promise<number | undefined> {
    return contract();
  }
}

@Remote({ baseUrl: 'http://gw/stock-service', timeoutMs: 1000 })
class StockRemote extends StockApi {}

afterEach(() => {
  httpClientMetrics.$testReset();
  provider.$testClear('http-client');
  config.$testReset();
});

describe('[3.1] metrics', () => {
  test('[3.1.1] requests are counted by remote, method and status; no answer is error', async () => {
    config.load({ sources: [testTool.source()] });
    const service = new RecordingMetrics();
    httpClientMetrics.attach(service);
    httpClientMetrics.attach(service);
    const fake = FakeHttpClientProvider.create().attach();
    // 200, 404 or a failure, by the path of the request.
    fake.answer = (request) => {
      if (request.url.endsWith('/down')) {
        throw new HttpClientNetworkError({ method: request.method, url: request.url });
      }
      return FakeHttpClientProvider.reply(request.url.endsWith('/missing') ? 404 : 200);
    };
    const orders = new HttpClient({
      name: 'order-service',
      baseUrl: 'http://gw/orders',
      timeoutMs: 1000,
    });
    await orders.get('/1');
    await assert.rejects(orders.get('/missing'));
    await assert.rejects(orders.post('/down', {}), HttpClientNetworkError);
    await new HttpClient({ baseUrl: 'http://gw/other', timeoutMs: 1000 }).get('/1');
    await new StockRemote().count();
    const text = service.render();
    assert.ok(
      text.includes(
        'http_client_requests_total{remote="order-service",method="GET",status="200"} 1',
      ),
    );
    assert.ok(
      text.includes(
        'http_client_requests_total{remote="order-service",method="GET",status="404"} 1',
      ),
    );
    assert.ok(
      text.includes(
        'http_client_requests_total{remote="order-service",method="POST",status="error"} 1',
      ),
    );
    assert.ok(
      text.includes('http_client_requests_total{remote="main",method="GET",status="200"} 1'),
    );
    assert.ok(
      text.includes('http_client_requests_total{remote="StockRemote",method="GET",status="200"} 1'),
    );
    assert.ok(
      text.includes(
        'http_client_request_duration_seconds_count{remote="order-service",method="GET"} 2',
      ),
    );
    assert.ok(!text.includes('http://gw'));
  });
});
