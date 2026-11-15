import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, Output, provider } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { MetricsService } from '@leyyo/app-infra';
import { contract, Get, HttpApi } from '@leyyo/common-http';
import { HttpClient, httpClientMetrics, HttpClientNetworkError, Remote } from '@leyyo/http';
import { FakeHttpClientProvider } from '@leyyo/http/testing';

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
    const service = new MetricsService();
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
    const text = await service.render();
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
