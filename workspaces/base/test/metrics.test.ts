import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, Output, provider, testResets } from '@leyyo/core';
import { testTool, type RecordingInfra } from '@leyyo/core/testing';
import { contract, Get, HttpApi } from '@leyyo/common-http';
import { HttpClient, httpClientMetrics, HttpClientNetworkError, Remote } from '@leyyo/http';
import { FakeHttpClientProvider } from '@leyyo/http/testing';

/**
 * The measurements of the recorder of the core contracts (`testTool.infra()`), which stands in for
 * `@leyyo/app-infra`, as lines of the Prometheus text format: `name{labels} value`; a histogram
 * counts its observations as `name_count`.
 */
function render(infra: RecordingInfra): string {
  const values = new Map<string, number>();
  for (const metric of infra.metrics.values()) {
    const name = metric.kind === 'histogram' ? `${metric.spec.name}_count` : metric.spec.name;
    for (const call of metric.calls) {
      const text = Object.entries(call.labels)
        .map(([k, v]) => `${k}="${v}"`)
        .join(',');
      const key = `${name}{${text}}`;
      values.set(key, (values.get(key) ?? 0) + (call.op === 'observe' ? 1 : call.value));
    }
  }
  return [...values].map(([key, value]) => `${key} ${String(value)}`).join('\n');
}

@HttpApi('/stock')
class StockApi {
  @Get('/count')
  @Output('leyyo.core.Integer | undefined')
  count(): Promise<number | undefined> {
    return contract();
  }
}

@Remote({ baseUrl: 'https://gw/stock-service', timeoutMs: 1000 })
class StockRemote extends StockApi {}

afterEach(async () => {
  httpClientMetrics.$testReset();
  provider.$testClear('http-client');
  config.$testReset();
  await testResets.$testRun();
});

describe('metrics', () => {
  test('[http-t168] requests are counted by remote, method and status; no answer is error', async () => {
    config.load({ sources: [testTool.source()] });
    const infra = testTool.infra();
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
      baseUrl: 'https://gw/orders',
      timeoutMs: 1000,
    });
    await orders.get('/1');
    await assert.rejects(orders.get('/missing'));
    await assert.rejects(orders.post('/down', {}), HttpClientNetworkError);
    await new HttpClient({ baseUrl: 'https://gw/other', timeoutMs: 1000 }).get('/1');
    await new StockRemote().count();
    const text = render(infra);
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
    assert.ok(!text.includes('https://gw'));
  });
});
