import type { ProviderFactory } from '@leyyo/core';
import {
  HttpClientProvider,
  HttpClientSetup,
  type HttpClientReply,
  type HttpClientRequest,
  type HttpClientSetupOptions,
  type HttpClientStreamReply,
} from '@leyyo/http';
import http, { type ClientRequest, type IncomingMessage } from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { pipeline } from 'node:stream';

/** Options a `node:http` setup collects. */
export interface NodeClientSetupOptions extends HttpClientSetupOptions {
  readonly node?: https.AgentOptions;
}

/** The setup of `NodeClientProvider`: `.node(...)`, `.client(...)`, `.attach()`. */
export class NodeClientSetup extends HttpClientSetup<NodeClientProvider, NodeClientSetupOptions> {
  /**
   * The options of the two agents, `http.Agent` and `https.Agent` (`maxSockets`, `ca`, `cert`...),
   * over `{ keepAlive: true, timeout: 5000, scheduling: 'lifo' }`, those of Node.js's own agent.
   */
  node(options: https.AgentOptions): this {
    return this.set('node', options);
  }
}

/** The agents of `http:` and `https:` URLs. */
interface Agents {
  readonly http: http.Agent;
  readonly https: https.Agent;
}

/** What `http.globalAgent` of Node.js has: connections are kept, an idle one for 5 seconds. */
const AGENT_DEFAULTS: https.AgentOptions = { keepAlive: true, timeout: 5000, scheduling: 'lifo' };

/** How long `close` waits for the running requests before it cuts them. */
const CLOSE_TIMEOUT_MS = 5_000;

/**
 * Sends the requests of every `HttpClient` through `node:http` and `node:https`, without a
 * library: `NodeClientProvider.create().node({ maxSockets: 50 }).client({ timeoutMs: 5000 }).attach()`.
 * `native` is the pair of agents. Redirects are not followed: a 3xx is the answer.
 */
export class NodeClientProvider extends HttpClientProvider<Agents> {
  readonly native: Agents;
  override readonly supportsAddressGuard = true;
  private readonly _options: https.AgentOptions;
  /**
   * The agents of guarded requests, by their guard's lookup. An agent finds a kept connection by
   * host and port only, so a guarded request never shares the connections of the others.
   */
  private readonly _guarded = new Map<LookupFunction, Agents>();
  /** The requests that still hold their connection; `close` waits for them. */
  private readonly _running = new Set<ClientRequest>();

  /** The setup of the `node:http` provider. */
  static create(name?: string): NodeClientSetup {
    const factory: ProviderFactory<NodeClientProvider, NodeClientSetupOptions> = (o, n) =>
      new NodeClientProvider(n, o);
    return new NodeClientSetup(name, factory);
  }

  protected constructor(name: string | undefined, options: Readonly<NodeClientSetupOptions>) {
    super('node', name, options.client);
    this._options = { ...AGENT_DEFAULTS, ...options.node };
    this.native = this._agents(this._options);
  }

  /**
   * Closes the agents: their idle connections at once, the requests still running when they end,
   * cut after `CLOSE_TIMEOUT_MS`.
   */
  override async close(): Promise<void> {
    const agents = [this.native, ...this._guarded.values()].flatMap((a) => [a.http, a.https]);
    this._guarded.clear();
    for (const agent of agents) {
      for (const socket of Object.values(agent.freeSockets).flatMap((s) => s ?? [])) {
        socket.destroy();
      }
    }
    const running = [...this._running].map(
      (request) =>
        new Promise<void>((resolve) => {
          request.once('close', resolve);
        }),
    );
    if (running.length > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, CLOSE_TIMEOUT_MS);
        timer.unref();
      });
      await Promise.race([Promise.all(running), late]);
      clearTimeout(timer);
    }
    for (const agent of agents) {
      agent.destroy();
    }
  }

  /** Sends the request with `node:http`; every status is an answer. */
  async send(request: HttpClientRequest): Promise<HttpClientReply> {
    const agents = this._agentsOf(request);
    const limit = new AbortController();
    const timer = setTimeout(() => {
      limit.abort();
    }, request.timeoutMs);
    const signal =
      request.signal === undefined ? limit.signal : AbortSignal.any([request.signal, limit.signal]);
    try {
      const res = await this._open(request, agents, signal);
      const headers = this.headersOf(res.headers);
      return {
        status: res.statusCode ?? 0,
        headers,
        body: await this.readLimited(res, request, headers, () => {
          res.destroy();
        }),
      };
    } catch (e) {
      throw this.failure(e, request, { isTimeout: limit.signal.aborted });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Gives the answer once its headers came, its body as it comes; the time limit runs until the
   * headers.
   */
  override async stream(request: HttpClientRequest): Promise<HttpClientStreamReply> {
    const agents = this._agentsOf(request);
    const limit = this.streamLimit(request);
    const fallback = (e: unknown): Error => this.failure(e, request, { isTimeout: false });
    try {
      const res = await this._open(request, agents, limit.signal);
      limit.headersCame();
      return {
        status: res.statusCode ?? 0,
        headers: this.headersOf(res.headers),
        body: this.bodyOf(res, (e) => limit.failure(e, fallback), limit.stop),
      };
    } catch (e) {
      throw limit.failure(e, fallback);
    }
  }

  /** Sends the request and answers once the headers came. */
  private _open(
    request: HttpClientRequest,
    agents: Agents,
    signal: AbortSignal,
  ): Promise<IncomingMessage> {
    const isSecure = request.url.startsWith('https:');
    const body = this.nodeBodyOf(request);
    return new Promise((resolve, reject) => {
      const sent = (isSecure ? https : http).request(request.url, {
        agent: isSecure ? agents.https : agents.http,
        method: request.method,
        headers: this._framed(request),
        signal,
      });
      this._running.add(sent);
      sent.once('close', () => {
        this._running.delete(sent);
      });
      sent.once('response', resolve);
      // Stays after the answer came: a connection that breaks then fails the read of the body.
      sent.on('error', reject);
      if (body === undefined || Buffer.isBuffer(body)) {
        sent.end(body);
        return;
      }
      pipeline(body, sent, (e) => {
        if (e) {
          reject(e);
        }
      });
    });
  }

  /**
   * The headers with the one that says how long the body is. Node.js writes none of itself for a
   * method that rarely has a body (`DELETE`, `GET`): the server would read the body as the next
   * request of the connection.
   */
  private _framed(request: HttpClientRequest): Record<string, string> {
    const { body } = request;
    const headers = { ...request.headers };
    const names = new Set(Object.keys(headers).map((n) => n.toLowerCase()));
    if (body === undefined || names.has('content-length') || names.has('transfer-encoding')) {
      return headers;
    }
    if (body instanceof Uint8Array) {
      headers['Content-Length'] = String(body.byteLength);
    } else {
      headers['Transfer-Encoding'] = 'chunked';
    }
    return headers;
  }

  /** The agents of a request: the guarded ones of its lookup when it has `addressGuard`. */
  private _agentsOf(request: HttpClientRequest): Agents {
    const lookup = this.guardOf(request);
    if (lookup === undefined) {
      return this.native;
    }
    let agents = this._guarded.get(lookup);
    if (agents === undefined) {
      agents = this._agents({ ...this._options, lookup });
      this._guarded.set(lookup, agents);
    }
    return agents;
  }

  /** Both agents with the same options. */
  private _agents(options: https.AgentOptions): Agents {
    return { http: new http.Agent(options), https: new https.Agent(options) };
  }
}
