import { Agent as HttpAgent, type IncomingMessage } from 'node:http';
import { Agent as HttpsAgent } from 'node:https';
import type { LookupFunction } from 'node:net';
import type { ProviderFactory } from '@leyyo/core';
import {
  DEFAULT_MAX_RESPONSE_BYTES,
  HttpClientNetworkError,
  HttpClientResponseTooLargeError,
  HttpClientProvider,
  HttpClientSetup,
  type HttpClientReply,
  type HttpClientRequest,
  type HttpClientSetupOptions,
  type HttpClientStreamReply,
} from '@leyyo/http';
import { PassThrough, Readable } from 'node:stream';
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
   * (`superagent.agent().ca(cert)`); a new one by default, which keeps no cookies. An agent given
   * here keeps the cookies of every answer and sends them with the requests of every `HttpClient`,
   * whoever they are made for: only for a target the application calls as one user. Its `redirects` setting is overridden:
   * redirects are never followed.
   */
  agent(agent: SuperagentAgent): this {
    return this.set('agent', agent);
  }
}

/**
 * An agent whose cookie jar takes nothing in: the provider sends the requests of the whole process,
 * and one user's session must not go out with the request of another.
 */
function agentWithoutCookies(): SuperagentAgent {
  const agent = superagent.agent();
  agent.jar.setCookies = () => [];
  return agent;
}

/** Codes of a superagent timeout. */
const TIMEOUT_CODES = ['ECONNABORTED', 'ETIMEDOUT'];

/**
 * Sends the requests of every `HttpClient` through superagent:
 * `SuperagentProvider.create().agent(superagent.agent().ca(cert)).client({ timeoutMs: 5000 })
 * .attach()`. `native` is the agent. Redirects are not followed: a 3xx is the answer, so the token
 * and the context never reach another host.
 */
export class SuperagentProvider extends HttpClientProvider<SuperagentAgent> {
  readonly native: SuperagentAgent;
  override readonly supportsAddressGuard = true;
  /** The Node.js agents of guarded requests, by their guard's lookup. */
  private readonly _guarded = new Map<LookupFunction, { http: HttpAgent; https: HttpsAgent }>();

  /** The setup of the superagent provider. */
  static create(name?: string): SuperagentSetup {
    const factory: ProviderFactory<SuperagentProvider, SuperagentSetupOptions> = (o, n) =>
      new SuperagentProvider(n, o);
    return new SuperagentSetup(name, factory);
  }

  protected constructor(name: string | undefined, options: Readonly<SuperagentSetupOptions>) {
    super('superagent', name, options.client);
    this.native = options.agent ?? agentWithoutCookies();
  }

  /** Sends the request; superagent sends no stream, so a stream body is read whole first. */
  async send(given: HttpClientRequest): Promise<HttpClientReply> {
    const agent = this._agentOf(given);
    const { signal } = given;
    const aborted = this._aborted(signal, (e) => this._failure(e, given));
    let onAbort: (() => void) | undefined;
    try {
      const request = await this._readBefore(given, signal, aborted.promise);
      const req = this._request(request);
      if (agent !== undefined) {
        req.agent(agent);
      }
      onAbort = (): void => {
        req.abort();
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      // An aborted request never settles in superagent; the signal ends the wait instead.
      const res = await Promise.race([req.then((r) => r), aborted.promise]);
      return {
        status: res.status,
        headers: this.headersOf(res.headers),
        body: this._bodyOf(res),
      };
    } catch (e) {
      throw this._failure(e, given);
    } finally {
      if (onAbort !== undefined) {
        signal?.removeEventListener('abort', onAbort);
      }
      aborted.dispose();
    }
  }

  /**
   * Gives the answer once its headers came, its body as it comes; the time limit runs until the
   * headers.
   */
  override async stream(given: HttpClientRequest): Promise<HttpClientStreamReply> {
    const agent = this._agentOf(given);
    const limit = this.streamLimit(given);
    const fallback = (e: unknown): Error => this._failure(e, given);
    const request = await this._readForStream(given, limit, fallback);
    let req = this.native[this._methodOf(request)](request.url)
      .set({ ...request.headers })
      .redirects(0);
    if (agent !== undefined) {
      req = req.agent(agent);
    }
    if (request.body !== undefined) {
      const asIs = (data: unknown): string => data as string;
      req = req.serialize(asIs).send(Buffer.from(request.body));
    }
    const onAbort = (): void => {
      req.abort();
    };
    limit.signal.addEventListener('abort', onAbort, { once: true });
    const body = new PassThrough();
    // The body is read when the caller iterates it, maybe much later or never: until then an error
    // (a reset connection, a broken gzip) would have no listener and end the process. It stays on
    // the stream, and the iteration throws it.
    body.on('error', () => undefined);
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
      res.once('error', (e) => body.destroy(e));
      res.once('aborted', () =>
        body.destroy(
          new HttpClientNetworkError({ method: request.method, url: request.url.split('?')[0] }),
        ),
      );
      return {
        status: res.statusCode ?? 0,
        headers: this.headersOf(res.headers),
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
      .redirects(0)
      .ok(() => true)
      .timeout({ deadline: request.timeoutMs })
      .buffer(true)
      .parse((res, done) => {
        const limit = request.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
        const chunks: Buffer[] = [];
        let size = 0;
        let isOver = false;
        const over = (): void => {
          isOver = true;
          (res as unknown as IncomingMessage).destroy();
          done(
            new HttpClientResponseTooLargeError({
              method: request.method,
              url: request.url.split('?')[0],
              limitBytes: limit,
            }),
            undefined,
          );
        };
        const length = Number((res as unknown as IncomingMessage).headers['content-length']);
        if (Number.isFinite(length) && length > limit) {
          over();
          return;
        }
        res.on('data', (chunk: Buffer) => {
          if (isOver) {
            return;
          }
          size += chunk.byteLength;
          if (size > limit) {
            over();
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          if (!isOver) {
            done(null, Buffer.concat(chunks));
          }
        });
      });
    if (request.body === undefined) {
      return req;
    }
    // The body is encoded already; without this superagent writes a JSON of the buffer.
    const asIs = (data: unknown): string => data as string;
    return req.serialize(asIs).send(Buffer.from(request.body));
  }

  /**
   * The Node.js agent of a request with `addressGuard`: one for http and one for https per lookup,
   * kept; `undefined` for a request without it.
   */
  private _agentOf(request: HttpClientRequest): HttpAgent | undefined {
    const lookup = this.guardOf(request);
    if (lookup === undefined) {
      return undefined;
    }
    let agents = this._guarded.get(lookup);
    if (agents === undefined) {
      agents = { http: new HttpAgent({ lookup }), https: new HttpsAgent({ lookup }) };
      this._guarded.set(lookup, agents);
    }
    return request.url.startsWith('https:') ? agents.https : agents.http;
  }

  /** Closes the agents of guarded requests the provider made; the application's agent stays. */
  override close(): Promise<void> {
    for (const agents of this._guarded.values()) {
      agents.http.destroy();
      agents.https.destroy();
    }
    this._guarded.clear();
    return Promise.resolve();
  }

  /** The method of the agent that sends `request.method`. */
  private _methodOf(
    request: HttpClientRequest,
  ): 'get' | 'head' | 'post' | 'put' | 'patch' | 'delete' | 'options' {
    return request.method.toLowerCase() as 'get';
  }

  /** `_readBefore` of a streamed answer, within its time limit. */
  private async _readForStream(
    given: HttpClientRequest,
    limit: ReturnType<SuperagentProvider['streamLimit']>,
    fallback: (e: unknown) => Error,
  ): Promise<HttpClientRequest & { readonly body?: Uint8Array }> {
    const aborted = this._aborted(limit.signal, (e) => limit.failure(e, fallback));
    try {
      return await this._readBefore(given, limit.signal, aborted.promise);
    } catch (e) {
      throw limit.failure(e, fallback);
    } finally {
      aborted.dispose();
    }
  }

  /**
   * The request with its body read whole, unless `signal` aborts first: `aborted` ends the wait
   * and the source is read no further. superagent never looks at a signal, so a request that was
   * canceled before it is made must not be made at all.
   */
  private async _readBefore(
    given: HttpClientRequest,
    signal: AbortSignal | undefined,
    aborted: Promise<never>,
  ): Promise<HttpClientRequest & { readonly body?: Uint8Array }> {
    const { body, ...rest } = given;
    const source =
      body === undefined || body instanceof Uint8Array ? body : this._until(body, signal);
    const reading = this.wholeBody({ ...rest, ...(source === undefined ? {} : { body: source }) });
    const request = await Promise.race([reading, aborted]);
    return signal?.aborted === true ? aborted : request;
  }

  /**
   * The chunks of a body until `signal` aborts. A stream is destroyed then, so it holds its file or
   * socket no longer; another source can only be left at its next chunk.
   * @yields {Uint8Array} A chunk of the body.
   */
  private async *_until(
    body: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
    signal: AbortSignal | undefined,
  ): AsyncIterable<Uint8Array> {
    const source = body instanceof ReadableStream ? Readable.fromWeb(body) : body;
    const stop = (): void => {
      if (source instanceof Readable) {
        source.destroy();
      }
    };
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted === true) {
      stop();
    }
    try {
      for await (const chunk of source) {
        if (signal?.aborted === true) {
          return;
        }
        yield chunk as Uint8Array;
      }
    } finally {
      signal?.removeEventListener('abort', stop);
    }
  }

  /**
   * A promise that rejects with `failure` when `signal` aborts and never settles without one;
   * `dispose` removes its listener, so a signal shared by many requests keeps none of them.
   */
  private _aborted(
    signal: AbortSignal | undefined,
    failure: (e: unknown) => Error,
  ): {
    readonly promise: Promise<never>;
    readonly dispose: () => void;
  } {
    let fail: (() => void) | undefined;
    const promise = new Promise<never>((_resolve, reject) => {
      if (signal === undefined) {
        return;
      }
      fail = (): void => {
        reject(failure(signal.reason));
      };
      if (signal.aborted) {
        fail();
      } else {
        signal.addEventListener('abort', fail, { once: true });
      }
    });
    // It may reject while nothing waits for it.
    promise.catch(() => undefined);
    return {
      promise,
      dispose: () => {
        if (fail !== undefined) {
          signal?.removeEventListener('abort', fail);
        }
      },
    };
  }

  /** The body the parser collected; empty for a HEAD or a 204. */
  private _bodyOf(res: Response): Uint8Array {
    const body: unknown = res.body;
    return body instanceof Uint8Array ? new Uint8Array(body) : new Uint8Array();
  }

  /** The error class of a failed request: canceled by the caller, timed out, or the network. */
  private _failure(e: unknown, request: HttpClientRequest): Error {
    const code = (e as { code?: unknown } | null)?.code;
    const isTimeout = (e as { timeout?: unknown } | null)?.timeout !== undefined;
    return this.failure(e, request, {
      isTimeout: isTimeout || (typeof code === 'string' && TIMEOUT_CODES.includes(code)),
    });
  }
}
