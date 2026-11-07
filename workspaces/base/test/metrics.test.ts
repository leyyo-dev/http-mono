import { afterEach, describe, expect, it } from 'vitest';
import { config, Output, provider, type ProviderFactory } from '@leyyo/core';
import { MetricsService } from '@leyyo/app-infra';
import { contract, Get, HttpApi } from '@leyyo/common-http';
import {
  HttpClient,
  httpClientMetrics,
  HttpClientNetworkError,
  HttpClientProvider,
  HttpClientSetup,
  Remote,
  type HttpClientReply,
  type HttpClientRequest,
  type HttpClientSetupOptions,
} from '@leyyo/http';

/** Answers 200, 404 or fails, by the path of the request. */
class FakeProvider extends HttpClientProvider<undefined> {
  readonly native = undefined;

  static create(): HttpClientSetup<FakeProvider> {
    const factory: ProviderFactory<FakeProvider, HttpClientSetupOptions> = (o, n) =>
      new FakeProvider(n, o);
    return new HttpClientSetup(undefined, factory);
  }

  protected constructor(name: string | undefined, options: Readonly<HttpClientSetupOptions>) {
    super('fake', name, options.client);
  }

  send(request: HttpClientRequest): Promise<HttpClientReply> {
    if (request.url.endsWith('/down')) {
      return Promise.reject(
        new HttpClientNetworkError({ method: request.method, url: request.url }),
      );
    }
    const status = request.url.endsWith('/missing') ? 404 : 200;
    return Promise.resolve({ status, headers: {}, body: new Uint8Array() });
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
  it('[3.1.1] requests are counted by remote, method and status; no answer is error', async () => {
    config.load({ sources: [{ name: 'test', keys: () => [], get: () => undefined }] });
    const service = new MetricsService();
    httpClientMetrics.attach(service);
    httpClientMetrics.attach(service);
    FakeProvider.create().attach();
    const orders = new HttpClient({
      name: 'order-service',
      baseUrl: 'http://gw/orders',
      timeoutMs: 1000,
    });
    await orders.get('/1');
    await expect(orders.get('/missing')).rejects.toThrow();
    await expect(orders.post('/down', {})).rejects.toBeInstanceOf(HttpClientNetworkError);
    await new HttpClient({ baseUrl: 'http://gw/other', timeoutMs: 1000 }).get('/1');
    await new StockRemote().count();
    const text = await service.render();
    expect(text).toContain(
      'http_client_requests_total{remote="order-service",method="GET",status="200"} 1',
    );
    expect(text).toContain(
      'http_client_requests_total{remote="order-service",method="GET",status="404"} 1',
    );
    expect(text).toContain(
      'http_client_requests_total{remote="order-service",method="POST",status="error"} 1',
    );
    expect(text).toContain(
      'http_client_requests_total{remote="default",method="GET",status="200"} 1',
    );
    expect(text).toContain(
      'http_client_requests_total{remote="StockRemote",method="GET",status="200"} 1',
    );
    expect(text).toContain(
      'http_client_request_duration_seconds_count{remote="order-service",method="GET"} 2',
    );
    expect(text).not.toContain('http://gw');
  });
});
