import { DeveloperError, testResets } from '@leyyo/core';
import type { HttpClient } from './client.ts';

/**
 * The clients the application attached, by name (`prv.6.4`): a package that is given a client
 * by name (`httpSchedulerNotifier('panel')`) reads it here. The clients a `@Remote` makes for
 * itself are not in it.
 */
export interface HttpClients {
  /**
   * The client attached under `name`.
   * @throws {DeveloperError} `leyyo.http.client.unknown` when none is.
   */
  get(name: string): HttpClient;
  /** The client attached under `name`, if any. */
  find(name: string): HttpClient | undefined;
  /** Every attached client, in the order they were attached. */
  list(): readonly HttpClient[];
  /**
   * Keeps a client under its name; `HttpClient.attach()` calls it.
   * @throws {DeveloperError} `leyyo.http.client.name-taken` when another client has the name.
   * @internal
   */
  add(client: HttpClient): void;
  /** Forgets every client. Only for tests. */
  $testReset(): void;
}

class HttpClientsImpl implements HttpClients {
  private readonly _clients = new Map<string, HttpClient>();

  get(name: string): HttpClient {
    const client = this._clients.get(name);
    if (client === undefined) {
      throw new DeveloperError(
        'leyyo.http.client.unknown',
        `No HTTP client is attached as "${name}"; attach one with new HttpClient({ name, baseUrl }).attach()`,
        {
          name,
          attached: [...this._clients.keys()],
          hint: 'A package that is given an HTTP client by name finds it in httpClients, where only the clients the application attached are kept.',
          fix: `Attach a client with that name at the start of the application:\nnew HttpClient({ name: '${name}', baseUrl: config.get(XConfig).url }).attach();\nor pass the name of a client that is attached (see attached).`,
        },
      );
    }
    return client;
  }

  find(name: string): HttpClient | undefined {
    return this._clients.get(name);
  }

  list(): readonly HttpClient[] {
    return [...this._clients.values()];
  }

  add(client: HttpClient): void {
    const found = this._clients.get(client.name);
    if (found === client) {
      return;
    }
    if (found !== undefined) {
      throw new DeveloperError(
        'leyyo.http.client.name-taken',
        `An HTTP client is attached as "${client.name}" already; give each client its own name`,
        {
          name: client.name,
          hint: 'httpClients keeps one client per name, so a package given the name always finds the same client.',
          fix: "Give each attached client its own name: new HttpClient({ name: 'orders-admin', baseUrl }).attach(); attach a client once and reuse it.",
        },
      );
    }
    this._clients.set(client.name, client);
  }

  $testReset(): void {
    this._clients.clear();
  }
}

/** The attached HTTP clients by name: `httpClients.get('panel')`. */
export const httpClients: HttpClients = new HttpClientsImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.http.clients', () => {
  httpClients.$testReset();
});
