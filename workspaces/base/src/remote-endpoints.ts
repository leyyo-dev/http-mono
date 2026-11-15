import {
  type AnyClass,
  callEndpointTool,
  type CallEndpointInput,
  logger,
  provider,
  testResets,
} from '@leyyo/core';
import { joinPath, type HttpRoute } from '@leyyo/common-http';
import { HttpClientProvider } from './provider.ts';

/** The routes of one `@Remote` class, reported as client call endpoints. */
interface RemoteReport {
  readonly cls: AnyClass;
  readonly routes: readonly HttpRoute[];
  /** The address of the service; a function is read late, after the config is loaded. */
  readonly baseUrl: string | (() => string);
  /** The service it calls, when the remote names it. */
  readonly remote: string | undefined;
  /** The observer of each route by its member, once declared. */
  observers?: Map<string, () => void>;
}

/**
 * Reports the routes of the `@Remote` classes on the hub (`callEndpointTool` of `@leyyo/core`):
 * declared at bootstrap, once the config gives their addresses, or at their first call; observed
 * at the first call of each route. The target is the path the service serves, the path of
 * `baseUrl` (its context path) and the route's template: `/orders-api/orders/:orderId`.
 */
export interface RemoteEndpoints {
  /** Remembers the routes of a `@Remote` class; `@Remote` calls it. */
  add(
    cls: AnyClass,
    routes: readonly HttpRoute[],
    baseUrl: string | (() => string),
    remote?: string,
  ): void;
  /** Declares the routes of every `@Remote` class not declared yet; the host does it at bootstrap. */
  declareAll(): void;
  /** Marks a route used: declares its class first when needed. */
  observe(cls: AnyClass, member: string): void;
  /** Forgets what was declared; the classes stay, they are defined once. Only for tests. */
  $testReset(): void;
}

const log = logger.named('leyyo.http.RemoteEndpoints');

class RemoteEndpointsImpl implements RemoteEndpoints {
  private readonly _reports = new Map<AnyClass, RemoteReport>();

  add(
    cls: AnyClass,
    routes: readonly HttpRoute[],
    baseUrl: string | (() => string),
    remote?: string,
  ): void {
    this._reports.set(cls, { cls, routes, baseUrl, remote });
  }

  declareAll(): void {
    for (const report of this._reports.values()) {
      this._declare(report);
    }
  }

  observe(cls: AnyClass, member: string): void {
    const report = this._reports.get(cls);
    if (report !== undefined) {
      this._declare(report)?.get(member)?.();
    }
  }

  $testReset(): void {
    for (const report of this._reports.values()) {
      delete report.observers;
    }
  }

  /** Declares the routes of a class once; `undefined` while its address cannot be read. */
  private _declare(report: RemoteReport): Map<string, () => void> | undefined {
    if (report.observers !== undefined) {
      return report.observers;
    }
    let basePath: string;
    try {
      const url = typeof report.baseUrl === 'function' ? report.baseUrl() : report.baseUrl;
      basePath = new URL(url).pathname;
    } catch (e) {
      // Never in the way: the call itself tells of a wrong address.
      log.debug('the address of a remote cannot be read yet', e, {
        remote: report.cls.name,
      });
      return undefined;
    }
    const tech = provider.find(HttpClientProvider)?.tech ?? 'unknown';
    const remote = report.remote ?? this._remoteOf(basePath);
    const observers = new Map<string, () => void>();
    for (const route of report.routes) {
      const endpoint: CallEndpointInput = {
        area: 'http',
        tech,
        role: 'client',
        method: route.method,
        target: joinPath(basePath, route.path),
        source: report.cls.name,
        ...(remote === undefined ? {} : { remote }),
      };
      callEndpointTool.declare(endpoint);
      observers.set(route.member, callEndpointTool.observer(endpoint));
    }
    report.observers = observers;
    return observers;
  }

  /**
   * The service of a base path: its first segment, the context path of the service, which is its
   * name (leyyo rule `inf.2.6`); none for a base path without one.
   */
  private _remoteOf(basePath: string): string | undefined {
    const [first] = basePath.split('/').filter((part) => part !== '');
    if (first === undefined || first === '') {
      return undefined;
    }
    try {
      return decodeURIComponent(first);
    } catch {
      // A malformed percent sequence names the service as it is written; the call itself is not
      // in the way of a name.
      return first;
    }
  }
}

/** The routes of the `@Remote` classes as client call endpoints. */
export const remoteEndpoints: RemoteEndpoints = new RemoteEndpointsImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.http.remote-endpoints', () => {
  remoteEndpoints.$testReset();
});
