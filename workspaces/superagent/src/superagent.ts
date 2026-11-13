import type { ErrorParams, ProviderFactory } from '@leyyo/core';
import {
  HttpClientCanceledError,
  HttpClientNetworkError,
  HttpClientProvider,
  HttpClientSetup,
  HttpClientTimeoutError,
  type HttpClientReply,
  type HttpClientRequest,
  type HttpClientSetupOptions,
  type HttpClientStreamReply,
} from '@leyyo/http';
import type { IncomingMessage } from 'node:http';
import { PassThrough } from 'node:stream';
import superagent, { type Response, type SuperAgentRequest } from 'superagent';

/** The agent of superagent: its cookies, TLS options and defaults are shared by the requests. */
export type SuperagentAgent = ReturnType<typeof superagent.agent>;

/** Options a superagent setup collects. */
export interface SuperagentSetupOptions extends HttpClientSetupOptions {
  readonly agent?: SuperagentAgent;
}

/** The setup of `SuperagentProvider`: `.agent(...)`, `.client(...)`, `.attach()`. */
export class SuperagentSetup extends HttpClientSetup<SuperagentProvider, SuperagentSetupOptions> {
  /**
   * The agent the requests go through, prepared by the application
   * (`superagent.agent().redirects(0).ca(cert)`); a new one by default.
   */
  agent(agent: SuperagentAgent): this {
    return this.set('agent', agent);
  }
}

/** Codes of a superagent timeout. */
const TIMEOUT_CODES = ['ECONNABORTED', 'ETIMEDOUT'];

/**
 * Sends the requests of every `HttpClient` through superagent:
 * `SuperagentProvider.create().agent(superagent.agent().redirects(0)).client({ timeoutMs: 5000 })
 * .attach()`. `native` is the agent.
 */
export class SuperagentProvider extends HttpClientProvider<SuperagentAgent> {
  readonly native: SuperagentAgent;

  /** The setup of the superagent provider. */
  static create(name?: string): SuperagentSetup {
    const factory: ProviderFactory<SuperagentProvider, SuperagentSetupOptions> = (o, n) =>
      new SuperagentProvider(n, o);
    return new SuperagentSetup(name, factory);
  }

  protected constructor(name: string | undefined, options: Readonly<SuperagentSetupOptions>) {
    super('superagent', name, options.client);
    this.native = options.agent ?? superagent.agent();
  }

  /** Sends the request with superagent; every status is an answer. */
  /** Sends the request; superagent sends no stream, so a stream body is read whole first. */
  async send(given: HttpClientRequest): Promise<HttpClientReply> {
    const request = await this.wholeBody(given);
    const req = this._request(request);
    const onAbort = (): void => {
      req.abort();
    };
    request.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      // An aborted request never settles in superagent; the signal ends the wait instead.
      const res = await Promise.race([req.then((r) => r), this._aborted(request)]);
      return { status: res.status, headers: this._headersOf(res), body: this._bodyOf(res) };
    } catch (e) {
      throw this._failure(e, request);
    } finally {
      request.signal?.removeEventListener('abort', onAbort);
    }
  }
  /**
   * Gives the answer once its headers came, its body as it comes; the time limit runs until the
   * headers.
   */
  override async stream(given: HttpClientRequest): Promise<HttpClientStreamReply> {
    const request = await this.wholeBody(given);
    const limit = this.streamLimit(request);
    const fallback = (e: unknown): Error => this._failure(e, request);
    let req = this.native[this._methodOf(request)](request.url).set({ ...request.headers });
    if (request.body !== undefined) {
      const asIs = (data: unknown): string => data as string;
      req = req.serialize(asIs).send(Buffer.from(request.body));
    }
    const onAbort = (): void => {
      req.abort();
    };
    limit.signal.addEventListener('abort', onAbort, { once: true });
    const body = new PassThrough();
    try {
      // `pipe` hands the raw answer on as it comes, whatever its status.
      const res = await new Promise<IncomingMessage>((resolve, reject) => {
        req.once('response', resolve);
        req.once('error', reject);
        limit.signal.addEventListener(
          'abort',
          () => {
            reject(limit.failure(limit.signal.reason, fallback));
          },
          { once: true },
        );
        req.pipe(body);
      });
      limit.headersCame();
      const headers: Record<string, string> = {};
      for (const [key, value] of Object.entries(res.headers)) {
        if (value !== undefined) {
          headers[key.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value;
        }
      }
      res.once('error', (e) => body.destroy(e));
      res.once('aborted', () =>
        body.destroy(
          new HttpClientNetworkError({ method: request.method, url: request.url.split('?')[0] }),
        ),
      );
      return {
        status: res.statusCode ?? 0,
        headers,
        body: this.bodyOf(body, (e) => limit.failure(e, fallback), limit.stop),
      };
    } catch (e) {
      throw limit.failure(e, fallback);
    }
  }

  /** The request of superagent: no error for a status, the body as bytes, the time limit. */
  private _request(request: HttpClientRequest & { readonly body?: Uint8Array }): SuperAgentRequest {
    const req = this.native[this._methodOf(request)](request.url)
      .set({ ...request.headers })
      .ok(() => true)
      .timeout({ deadline: request.timeoutMs })
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          done(null, Buffer.concat(chunks));
        });
      });
    if (request.body === undefined) {
      return req;
    }
    // The body is encoded already; without this superagent writes a JSON of the buffer.
    const asIs = (data: unknown): string => data as string;
    return req.serialize(asIs).send(Buffer.from(request.body));
  }

  /** The method of the agent that sends `request.method`. */
  private _methodOf(
    request: HttpClientRequest,
  ): 'get' | 'head' | 'post' | 'put' | 'patch' | 'delete' | 'options' {
    return request.method.toLowerCase() as 'get';
  }

  /** Rejects when the caller's signal aborts; never settles without one. */
  private _aborted(request: HttpClientRequest): Promise<never> {
    const signal = request.signal;
    return new Promise((_resolve, reject) => {
      if (signal === undefined) {
        return;
      }
      const fail = (): void => {
        reject(this._failure(signal.reason, request));
      };
      if (signal.aborted) {
        fail();
      } else {
        signal.addEventListener('abort', fail, { once: true });
      }
    });
  }

  /** Header names in lowercase, lists joined with `, `. */
  private _headersOf(res: Response): Record<string, string> {
    const headers: Record<string, string> = {};
    const given = res.headers as Record<string, string | readonly string[] | undefined>;
    for (const [key, value] of Object.entries(given)) {
      if (value !== undefined) {
        headers[key.toLowerCase()] = typeof value === 'string' ? value : value.join(', ');
      }
    }
    return headers;
  }

  /** The body the parser collected; empty for a HEAD or a 204. */
  private _bodyOf(res: Response): Uint8Array {
    const body: unknown = res.body;
    return body instanceof Uint8Array ? new Uint8Array(body) : new Uint8Array();
  }

  /** The error class of a failed request: canceled by the caller, timed out, or the network. */
  private _failure(e: unknown, request: HttpClientRequest): Error {
    if (e instanceof HttpClientCanceledError) {
      return e;
    }
    const params: ErrorParams = { method: request.method, url: request.url.split('?')[0] };
    if (request.signal?.aborted === true) {
      return HttpClientCanceledError.from(e, params);
    }
    const code = (e as { code?: unknown } | null)?.code;
    const isTimeout = (e as { timeout?: unknown } | null)?.timeout !== undefined;
    if (isTimeout || (typeof code === 'string' && TIMEOUT_CODES.includes(code))) {
      return HttpClientTimeoutError.from(e, { ...params, timeoutMs: request.timeoutMs });
    }
    return HttpClientNetworkError.from(e, params);
  }
}
