import { DeveloperError, type ProviderFactory } from '@leyyo/core';
import {
  HttpClientProvider,
  HttpClientSetup,
  type HttpClientReply,
  type HttpClientRequest,
  type HttpClientSetupOptions,
} from './provider.ts';

/** Answers a request of `MemoryHttpClientProvider` without a network. */
export type MemoryHttpClientHandler = (
  request: HttpClientRequest,
) => HttpClientReply | Promise<HttpClientReply>;

/** Options of `MemoryHttpClientSetup`, by setup method. */
export interface MemoryHttpClientSetupOptions extends HttpClientSetupOptions {
  readonly handle?: MemoryHttpClientHandler;
}

/** The setup of `MemoryHttpClientProvider`: `.handle(...)`, `.client(...)`, `.attach()`. */
export class MemoryHttpClientSetup extends HttpClientSetup<
  MemoryHttpClientProvider,
  MemoryHttpClientSetupOptions
> {
  /** The function that answers every request, e.g. one that sends it to an in-memory server. */
  handle(handler: MemoryHttpClientHandler): this {
    return this.set('handle', handler);
  }
}

/**
 * An HTTP client provider without a network, for tests: every request of every `HttpClient` and
 * remote goes to the handler given in `.handle(...)`. The test kit (`@leyyo/test`) points it at
 * its in-memory server, so a remote of the service calls the service itself.
 */
export class MemoryHttpClientProvider extends HttpClientProvider<undefined> {
  readonly native = undefined;
  private readonly _handle: MemoryHttpClientHandler;

  /** The setup of an in-memory HTTP client: `.handle(...)`, `.attach()`. */
  static create(name?: string): MemoryHttpClientSetup {
    const factory: ProviderFactory<MemoryHttpClientProvider, MemoryHttpClientSetupOptions> = (
      o,
      n,
    ) => new MemoryHttpClientProvider(n, o);
    return new MemoryHttpClientSetup(name, factory);
  }

  /**
   * Takes the handler of the setup.
   * @throws {DeveloperError} `leyyo.http.client.no-handler` at `.attach()` when the setup gave none.
   */
  protected constructor(name: string | undefined, options: Readonly<MemoryHttpClientSetupOptions>) {
    super('memory', name, options.client);
    if (options.handle === undefined) {
      throw new DeveloperError(
        'leyyo.http.client.no-handler',
        'MemoryHttpClientProvider has no handler; give one with .handle(...)',
        {
          hint: 'The memory provider has no network; every request goes to its handler, so it cannot answer without one.',
          fix: 'Give the handler in the setup: MemoryHttpClientProvider.create().client({ timeoutMs: 1000 }).handle((request) => ({ status: 200, headers: {}, body: undefined })).attach();',
        },
      );
    }
    this._handle = options.handle;
  }

  /** Gives the request to the handler. */
  async send(request: HttpClientRequest): Promise<HttpClientReply> {
    return this._handle(request);
  }
}
