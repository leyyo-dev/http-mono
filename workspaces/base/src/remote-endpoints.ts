import {
  type AnyClass,
  callEndpointTool,
  type CallEndpointInput,
  DeveloperError,
  logger,
  MultipleError,
  provider,
  testResets,
} from '@leyyo/core';
import { joinPath, type HttpRoute } from '@leyyo/common-http';
import type { HttpMethod } from './http-method.ts';
import { HttpClientProvider } from './provider.ts';
import { FQN } from './leyyo/namespace.ts';

/** A route whose `@Retry` leaves out its method, which may change something twice. */
export interface UnsafeRetry {
  /** The class and the member: `OrderRemote.create`. */
  readonly route: string;
  readonly method: HttpMethod;
}

/** The routes of one `@Remote` class, reported as client call endpoints. */
interface RemoteReport {
  readonly cls: AnyClass;
  readonly routes: readonly HttpRoute[];
  /** The address of the service; a function is read late, after the config is loaded. */
  readonly baseUrl: string | (() => string);
  /** The service it calls, when the remote names it. */
  readonly remote: string | undefined;
  /**
   * Builds the client of the class, which checks its options, and answers the routes that have no
   * time limit at any level.
   */
  readonly withoutTimeout: () => readonly string[];
  /** The routes whose `@Retry` leaves out their method. */
  readonly unsafeRetries: readonly UnsafeRetry[];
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
  add(report: Omit<RemoteReport, 'observers'>): void;
  /**
   * Checks every `@Remote` class before the application serves, since a wrong one fails at each of
   * its calls: a `@Retry` on a method that is not safe to repeat and, with a provider of the area,
   * its options, its address and a time limit for every route. A class defined later (a lazy unit)
   * is checked by its calls.
   * @throws {DeveloperError} `leyyo.http.remote.unsafe-retry` and
   * `leyyo.http.remote.missing-timeout`, each with every such route, and the errors of
   * `new HttpClient` (`leyyo.http.client.invalid-base-url`, ...).
   * @throws {MultipleError} of those errors when there are several.
   */
  verify(): void;
  /** The error of routes whose `@Retry` leaves out their method; the start and a call throw it. */
  unsafeRetryOf(found: readonly UnsafeRetry[]): DeveloperError;
  /** Declares the routes of every `@Remote` class not declared yet; the host does it at bootstrap. */
  declareAll(): void;
  /** Marks a route used: declares its class first when needed. */
  observe(cls: AnyClass, member: string): void;
  /** Forgets what was declared; the classes stay, they are defined once. Only for tests. */
  $testReset(): void;
}

const log = logger.named(FQN.of('RemoteEndpoints'));

class RemoteEndpointsImpl implements RemoteEndpoints {
  private readonly _reports = new Map<AnyClass, RemoteReport>();

  constructor() {
    // A hub attached after the remotes were declared reads them again; without one nothing is read.
    callEndpointTool.registerSource('http', 'client', () => this._declared());
  }

  add(report: Omit<RemoteReport, 'observers'>): void {
    this._reports.set(report.cls, { ...report });
  }

  verify(): void {
    const reports = [...this._reports.values()];
    const problems: unknown[] = [];
    const unsafe = reports.flatMap((report) => report.unsafeRetries);
    if (unsafe.length > 0) {
      problems.push(this.unsafeRetryOf(unsafe));
    }
    if (provider.find(HttpClientProvider) !== undefined) {
      problems.push(...this._clientProblems(reports));
    }
    if (problems.length > 1) {
      throw MultipleError.of(problems, 'Remotes that cannot be called as they are written', {
        count: problems.length,
      });
    }
    if (problems.length === 1) {
      throw problems[0];
    }
  }

  unsafeRetryOf(found: readonly UnsafeRetry[]): DeveloperError {
    const routes = found.map(({ route }) => route);
    const methods = [...new Set(found.map(({ method }) => method))];
    return new DeveloperError(
      'leyyo.http.remote.unsafe-retry',
      `@Retry on a route that may change something twice: ${found.map(({ route, method }) => `${route} (${method})`).join(', ')}`,
      {
        routes,
        methods,
        hint: `${methods.join(' and ')} is not idempotent: when a request timed out it may have been done already, and a retry would do it again.`,
        fix: `Remove @Retry from ${routes.join(', ')}; without methods it is for GET, HEAD, PUT, DELETE and OPTIONS. Only when the service makes it safe (an idempotency key), name the method: @Retry({ times: 2, methods: ['${methods.join("', '")}'] }).`,
      },
    );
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

  /** What the clients of the classes would fail with: their options, then the missing limits. */
  private _clientProblems(reports: readonly RemoteReport[]): unknown[] {
    const problems: unknown[] = [];
    const routes: string[] = [];
    for (const { cls, withoutTimeout } of reports) {
      try {
        routes.push(...withoutTimeout().map((member) => `${cls.name}.${member}`));
      } catch (e) {
        problems.push(e);
      }
    }
    if (routes.length > 0) {
      problems.push(
        new DeveloperError(
          'leyyo.http.remote.missing-timeout',
          `Remote routes without a time limit: ${routes.join(', ')}`,
          {
            routes,
            hint: 'A request without a time limit can hang forever, so each call of these routes would fail; the limit is taken from @Timeout of the route, then @Remote, then the provider, then the environment.',
            fix: 'Give it at one of the levels:\n@Remote({ baseUrl, timeoutMs: 3_000 })\n@Timeout(3_000) on the route\nAxiosProvider.create().client({ timeoutMs: 3_000 }) (the default of every client)\nHTTP_CLIENT_TIMEOUT_MS=3000 (the default from the environment)',
          },
        ),
      );
    }
    return problems;
  }

  /** Declares the routes of a class once; `undefined` while its address cannot be read. */
  private _declare(report: RemoteReport): Map<string, () => void> | undefined {
    if (report.observers !== undefined) {
      return report.observers;
    }
    const endpoints = this._endpointsOf(report);
    if (endpoints === undefined) {
      return undefined;
    }
    const observers = new Map<string, () => void>();
    for (const [member, endpoint] of endpoints) {
      callEndpointTool.declare(endpoint);
      observers.set(member, callEndpointTool.observer(endpoint));
    }
    report.observers = observers;
    return observers;
  }

  /**
   * The routes of the classes declared so far as call endpoints, read by `callEndpointTool` when
   * the hub gets its transport after them (leyyo/common-mono `docs/hooks.md`, section 9): built
   * again from the classes `@Remote` gave, never from a list of its own. A class not declared yet
   * (its address could not be read) is left to its own declaration.
   */
  private _declared(): CallEndpointInput[] {
    const declared: CallEndpointInput[] = [];
    for (const report of this._reports.values()) {
      if (report.observers !== undefined) {
        declared.push(...(this._endpointsOf(report) ?? []).map(([, endpoint]) => endpoint));
      }
    }
    return declared;
  }

  /** The routes of a class as call endpoints, by member; `undefined` while its address cannot be read. */
  private _endpointsOf(report: RemoteReport): [string, CallEndpointInput][] | undefined {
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
    return report.routes.map((route) => [
      route.member,
      {
        area: 'http',
        tech,
        role: 'client',
        method: route.method,
        target: joinPath(basePath, route.path),
        source: report.cls.name,
        ...(remote === undefined ? {} : { remote }),
      },
    ]);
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
