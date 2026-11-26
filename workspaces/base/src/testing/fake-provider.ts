import type { ProviderFactory } from '@leyyo/core';
import { HttpClientCanceledError } from '../errors/http-client-canceled.error.ts';
import {
  HttpClientProvider,
  HttpClientSetup,
  type HttpClientReply,
  type HttpClientRequest,
  type HttpClientSetupOptions,
} from '../provider.ts';

/**
 * A provider for tests: keeps every request in `sent` and answers the next of `replies`, else
 * what `answer` gives (200 without a body by default). A request whose signal aborted already
 * fails with `HttpClientCanceledError`, as a library would.
 * `FakeHttpClientProvider.create().client({ timeoutMs: 1000 }).attach()`.
 */
export class FakeHttpClientProvider extends HttpClientProvider<undefined> {
  readonly native = undefined;
  /** It opens no socket: of `addressGuard` only the check of an IP in the URL applies. */
  override readonly supportsAddressGuard = true;
  /** The requests, in the order they came. */
  readonly sent: HttpClientRequest[] = [];
  /** Answers given one by one before `answer` is asked. */
  replies: HttpClientReply[] = [];
  /** The answer of a request when `replies` is empty. */
  answer: (request: HttpClientRequest) => Promise<HttpClientReply> | HttpClientReply = () =>
    FakeHttpClientProvider.reply(200);

  /** The setup of the fake provider. */
  static create(name?: string): HttpClientSetup<FakeHttpClientProvider> {
    const factory: ProviderFactory<FakeHttpClientProvider, HttpClientSetupOptions> = (o, n) =>
      new FakeHttpClientProvider(n, o);
    return new HttpClientSetup(name, factory);
  }

  /** An answer with `body` as JSON; without a body, no content type and no bytes. */
  static reply(status: number, body?: unknown): HttpClientReply {
    return {
      status,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? new Uint8Array() : new TextEncoder().encode(JSON.stringify(body)),
    };
  }

  /** The body of a request (sent as bytes) as text; empty without one. */
  static textOf(request: HttpClientRequest | undefined): string {
    const body = request?.body;
    return body instanceof Uint8Array ? new TextDecoder().decode(body) : '';
  }

  protected constructor(name: string | undefined, options: Readonly<HttpClientSetupOptions>) {
    super('fake', name, options.client);
  }

  /** Keeps the request and answers it. */
  async send(request: HttpClientRequest): Promise<HttpClientReply> {
    this.sent.push(request);
    this.guardOf(request);
    if (request.signal?.aborted === true) {
      throw new HttpClientCanceledError({ method: request.method, url: request.url });
    }
    return this.replies.shift() ?? this.answer(request);
  }
}
