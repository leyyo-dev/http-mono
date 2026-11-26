import { DeveloperError, type ProviderFactory } from '@leyyo/core';
import { chunkReader } from '../chunk-reader.ts';
import {
  HttpClientProvider,
  HttpClientSetup,
  type HttpClientReply,
  type HttpClientRequest,
  type HttpClientSetupOptions,
  type HttpClientStreamReply,
} from '../provider.ts';

/**
 * What the handler of the memory provider answers: a reply, its body whole or as chunks (a
 * stream of server-sent events; a chunk source that throws stands for a broken connection).
 */
export interface MemoryHttpClientReply extends Omit<HttpClientReply, 'body'> {
  readonly body: Uint8Array | AsyncIterable<Uint8Array>;
}

/** Answers a request of `MemoryHttpClientProvider` without a network. */
export type MemoryHttpClientHandler = (
  request: HttpClientRequest,
) => MemoryHttpClientReply | Promise<MemoryHttpClientReply>;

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
  /** It opens no socket: of `addressGuard` only the check of an IP in the URL applies. */
  override readonly supportsAddressGuard = true;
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

  /** Gives the request to the handler; a body of chunks is read whole. */
  async send(request: HttpClientRequest): Promise<HttpClientReply> {
    this.guardOf(request);
    const reply = await this._handle(request);
    if (reply.body instanceof Uint8Array) {
      return { ...reply, body: reply.body };
    }
    return { ...reply, body: await chunkReader.readAll(reply.body) };
  }

  /** Gives the request to the handler; a body of chunks comes as the handler gives them. */
  override async stream(request: HttpClientRequest): Promise<HttpClientStreamReply> {
    this.guardOf(request);
    const reply = await this._handle(request);
    const body = reply.body;
    return {
      status: reply.status,
      headers: reply.headers,
      body: body instanceof Uint8Array ? this._whole(body) : body,
    };
  }

  /**
   * A whole body as one chunk.
   * @yields {Uint8Array} The body, when it has bytes.
   */
  private async *_whole(body: Uint8Array): AsyncGenerator<Uint8Array> {
    if (body.length > 0) {
      yield await Promise.resolve(body);
    }
  }
}
