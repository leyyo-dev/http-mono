import {
  backgroundWork,
  DeveloperError,
  logger,
  systemInfo,
  type HookConsumeOptions,
  type HookTransport,
  type StopWork,
} from '@leyyo/core';
import { AsyncLocalStorage } from 'node:async_hooks';
import { retryTool } from '@leyyo/util-retry';
import type { HttpClient } from './client.ts';
import { MAX_TIMER_MS } from './provider.ts';
import { FQN } from './leyyo/namespace.ts';

/**
 * The answer of `GET {path}/{channel}?mode=...&group=...&instance=...[&after=<cursor>][&ack=on]`,
 * the poll of `httpHookTransport`'s `consume`: the items of the channel for this poll, oldest
 * first. A `broadcast` poll gets the items written after its `after` and the cursor to ask with
 * next time (without a `cursor` the transport keeps the one it had); a `shared` poll gets the
 * items the server hands to this instance of the group, and its `cursor` is ignored.
 *
 * A `shared` poll with `ack=on` asks for acknowledgement (leyyo/common-mono `docs/hooks.md`,
 * section 3): a server that keeps it answers `ids`, one per item in the same order, and gives an
 * item whose id is not acknowledged (`POST {path}/{channel}/ack`) within its lease to another
 * poll of the group. A server without it answers no `ids`, and every item counts as taken.
 */
export interface HookPollResponse {
  readonly items: readonly unknown[];
  readonly cursor?: string;
  /** The delivery id of each item, in the order of `items`; only for an acknowledged poll. */
  readonly ids?: readonly string[];
}

/**
 * The body of `POST {path}/{channel}/ack`: the delivery ids of the items of a `shared` poll whose
 * handler ran, so the server keeps them from the other instances of the group.
 */
export interface HookAckRequest {
  readonly group: string;
  readonly instance: string;
  readonly ids: readonly string[];
}

/** Options of `httpHookTransport`. */
export interface HttpHookTransportOptions {
  /** The path the routes are under, below the client's `baseUrl`; `/leyyo/hooks` by default. */
  readonly path?: string;
  /** How long `consume` waits between two polls; 5000 ms by default. */
  readonly pollMs?: number;
  /**
   * The service, sent as `group` with every poll: the server keeps one cursor per group for a
   * `shared` channel. Kebab-case; the application's package name without its scope
   * (`systemInfo.serviceName` of `@leyyo/core`) by default. A `shared` `consume` without either
   * is a developer error.
   */
  readonly group?: string;
  /**
   * The instance (the pod), sent as `instance` with every poll. Kebab-case; the host name
   * (`HOSTNAME` of the pod), lowercase with every other character as `-`, by default.
   */
  readonly instance?: string;
  /**
   * How long the function `consume` gives back waits for the handler that is running when it
   * stops; 10000 ms by default. A handler that takes longer is left running, and an `error` line
   * says so once, so a stuck handler never holds the shutdown.
   */
  readonly stopTimeoutMs?: number;
  /**
   * How many times a `shared` consume tries an item again whose handler failed, 2 by default; 0
   * tries it once. The waits double from 100 ms and end when the consume stops. An item whose last
   * try fails is not acknowledged, so a server that keeps acknowledgements gives it to another
   * poll of the group after its lease; on a server without them it is lost (logged at `error`).
   * A `broadcast` handler is tried once.
   */
  readonly handlerRetries?: number;
}

const DEFAULT_PATH = '/leyyo/hooks';
const DEFAULT_POLL_MS = 5000;
const DEFAULT_STOP_TIMEOUT_MS = 10_000;
const DEFAULT_HANDLER_RETRIES = 2;
/** The first wait before a failed `shared` handler is tried again; it doubles with each try. */
const HANDLER_RETRY_DELAY_MS = 100;
/** `{area}.{event}` or `{area}.{command}`, each part in kebab-case (`sql.opened`). */
const CHANNEL = /^[a-z0-9]+(-[a-z0-9]+)*(\.[a-z0-9]+(-[a-z0-9]+)*)+$/;
const PATH = /^(\/[A-Za-z0-9._~-]+)+$/;
/** A group or an instance: kebab-case. */
const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
/** The modes of `HookConsumeOptions` (a type of `@leyyo/core`), to check a mode given at runtime. */
const MODES: readonly NonNullable<HookConsumeOptions['mode']>[] = ['shared', 'broadcast'];

const log = logger.named(FQN.of('HttpHookTransport'));

/** The consume whose handler runs in this async context: a stop from it cannot wait for itself. */
const handlerScope = new AsyncLocalStorage<symbol>();

/**
 * The HTTP transport of hooks (leyyo/common-mono `docs/hooks.md`, section 3) over an `HttpClient`:
 * `send` is `POST {path}/{channel}`, `request` is `POST {path}/{channel}/request` with the answer
 * as its body, `consume` polls `GET {path}/{channel}` every `pollMs` with `mode`, `group` and
 * `instance` in the query (and `after=<cursor>` for `broadcast`), the server answering a
 * `HookPollResponse`. Failures of `send` and `request` are the client's own errors: for an
 * `internal` client a refusal of the other side (an error status with a Leyyo error body) rejects
 * with the revived class (`ConflictError`, or the service's own subclass when it is registered
 * here), other failures with the `HttpError` class of the status, `HttpClientNetworkError`, ...;
 * an `external` client never revives, and a 401 or 403 it does not pass on is
 * `HttpClientUpstreamError`.
 *
 * The client is the application's and goes to a server of its own or of a third party. A client
 * without `service` or `tokenProvider` is `external` and sends nothing of the context, so the
 * correlation id and the baggage of the context that caused an event never leave with it; give
 * `audience: 'internal'` for a server of the same system.
 * @throws {DeveloperError} `leyyo.http.hook.invalid-options`.
 */
export function httpHookTransport(
  client: HttpClient,
  options: HttpHookTransportOptions = {},
): HookTransport {
  const path = (options.path ?? DEFAULT_PATH).replace(/\/+$/, '');
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  const stopTimeoutMs = options.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS;
  const handlerRetries = options.handlerRetries ?? DEFAULT_HANDLER_RETRIES;
  if (!PATH.test(path)) {
    throw new DeveloperError(
      'leyyo.http.hook.invalid-options',
      `path must be an absolute path without a query: ${options.path ?? ''}`,
      {
        option: 'path',
        value: options.path,
        hint: "The hook routes are below this path on the client's baseUrl; it starts with a slash and has no query, so every channel can be added to it.",
        fix: "Give an absolute path of URL-safe segments, e.g. httpHookTransport(client, { path: '/leyyo/hooks' }), or leave path out for /leyyo/hooks.",
      },
    );
  }
  if (!Number.isInteger(pollMs) || pollMs <= 0 || pollMs > MAX_TIMER_MS) {
    throw new DeveloperError(
      'leyyo.http.hook.invalid-options',
      'pollMs must be a positive integer of milliseconds',
      {
        option: 'pollMs',
        value: pollMs,
        hint: 'pollMs is how long consume waits between two polls, in whole milliseconds above zero and at most 2147483647 (the longest timer of Node.js; a longer one fires at once).',
        fix: 'Give a positive integer, e.g. httpHookTransport(client, { pollMs: 5_000 }), or leave it out for 5000.',
      },
    );
  }
  if (!Number.isInteger(stopTimeoutMs) || stopTimeoutMs <= 0 || stopTimeoutMs > MAX_TIMER_MS) {
    throw new DeveloperError(
      'leyyo.http.hook.invalid-options',
      'stopTimeoutMs must be a positive integer of milliseconds',
      {
        option: 'stopTimeoutMs',
        value: stopTimeoutMs,
        hint: 'stopTimeoutMs is how long a stop of consume waits for the running handler, in whole milliseconds above zero and at most 2147483647 (the longest timer of Node.js), so a stuck handler cannot hold the shutdown.',
        fix: 'Give a positive integer, e.g. httpHookTransport(client, { stopTimeoutMs: 10_000 }), or leave it out for 10000.',
      },
    );
  }
  if (!Number.isInteger(handlerRetries) || handlerRetries < 0) {
    throw new DeveloperError(
      'leyyo.http.hook.invalid-options',
      'handlerRetries must be a whole number of 0 or more',
      {
        option: 'handlerRetries',
        value: handlerRetries,
        hint: 'handlerRetries is how many times a shared consume tries an item again whose handler failed, before the item is logged as lost.',
        fix: 'Give a whole number of 0 or more, e.g. httpHookTransport(client, { handlerRetries: 2 }), or leave it out for 2.',
      },
    );
  }
  const group = options.group ?? systemInfo.serviceName;
  const instance = options.instance ?? instanceOf(systemInfo.instance);
  for (const [option, value] of [
    ['group', options.group],
    ['instance', options.instance],
  ] as const) {
    if (value !== undefined && !NAME.test(value)) {
      throw new DeveloperError(
        'leyyo.http.hook.invalid-options',
        `${option} must be kebab-case: ${value}`,
        {
          option,
          value,
          hint: `${option} is sent with every poll and the server keeps its cursors by it, so it has one form: kebab-case.`,
          fix: `Give ${option} in kebab-case, e.g. httpHookTransport(client, { ${option}: 'orders-service' }), or leave it out for the default (the service name for group, the host name for instance).`,
        },
      );
    }
  }
  const route = (channel: string): string => `${path}/${checkChannel(channel)}`;
  return {
    async send(channel: string, data: object): Promise<void> {
      await client.post(route(channel), data);
    },
    async request<R>(channel: string, data?: object): Promise<R> {
      const response = await client.post<R>(`${route(channel)}/request`, data);
      return response.body;
    },
    consume(
      channel: string,
      handler: (data: unknown) => Promise<void>,
      consumeOptions: HookConsumeOptions = {},
    ): Promise<() => Promise<void>> {
      // A check that fails rejects the promise instead of throwing.
      return Promise.resolve().then(() => start(channel, handler, consumeOptions));
    },
  };

  /** Checks a consume and starts its polls. */
  function start(
    channel: string,
    handler: (data: unknown) => Promise<void>,
    consumeOptions: HookConsumeOptions,
  ): () => Promise<void> {
    const target = route(channel);
    const mode = consumeOptions.mode ?? 'shared';
    if (!MODES.includes(mode)) {
      throw new DeveloperError(
        'leyyo.http.hook.invalid-options',
        `mode must be shared or broadcast: ${mode}`,
        {
          option: 'mode',
          value: mode,
          channel,
          hint: 'A shared consume hands each item to one instance of the group; a broadcast consume hands every item to every instance.',
          fix: "Give mode: 'shared' (the default) or mode: 'broadcast' to consume(channel, handler, { mode }).",
        },
      );
    }
    if (mode === 'shared' && group === undefined) {
      throw new DeveloperError(
        'leyyo.http.hook.missing-group',
        'A shared consume needs the group: give { group } to httpHookTransport',
        {
          channel,
          hint: 'The server keeps the cursor of a shared channel per group (the service), and the service name is not known here.',
          fix: "Give the group to the transport, httpHookTransport(client, { group: 'orders-service' }), or set the service name of the application (systemInfo.serviceName, its package name); for every instance to get every item use { mode: 'broadcast' }.",
        },
      );
    }
    return poll(client, target, channel, { pollMs, stopTimeoutMs, handlerRetries }, handler, {
      mode,
      group,
      instance,
    });
  }
}

/**
 * Checks a channel, which becomes a part of the path.
 * @throws {DeveloperError} `leyyo.http.hook.invalid-channel`.
 */
function checkChannel(channel: string): string {
  if (!CHANNEL.test(channel)) {
    throw new DeveloperError(
      'leyyo.http.hook.invalid-channel',
      `A channel is {area}.{event} in kebab-case: ${channel}`,
      {
        channel,
        hint: 'A channel becomes a part of the path of the hook routes, so it is dot-separated kebab-case parts: {area}.{event} or {area}.{command}.',
        fix: "Name the channel like 'sql.opened' or 'orders.order-created': lowercase kebab-case parts separated by dots, at least two parts.",
      },
    );
  }
  return channel;
}

/** A host name as an instance: lowercase, other characters as `-` (`Pod_1.a` -> `pod-1-a`). */
function instanceOf(hostname: string): string {
  return hostname.toLowerCase().replace(/[^a-z0-9-]/g, '-');
}

/** What every poll of a channel sends besides its cursor. */
interface PollQuery {
  readonly mode: 'shared' | 'broadcast';
  readonly group: string | undefined;
  readonly instance: string;
}

/** The delivery ids of an answer, when it has one valid id per item; else none. */
function idsOf(answer: HookPollResponse): readonly string[] | undefined {
  const { ids } = answer;
  return Array.isArray(ids) &&
    ids.length === answer.items.length &&
    ids.every((i) => typeof i === 'string')
    ? ids
    : undefined;
}

/**
 * Polls the route at once and then `pollMs` after each poll ends, so polls never overlap. A
 * failed poll is logged and tried again with the same cursor. Only `broadcast` keeps a cursor and
 * sends it as `after`; for `shared` the server keeps it per group.
 *
 * A failing `broadcast` handler is logged (`warn`) and the next item goes on. The items of a
 * `shared` poll were handed to this instance only, so a failing handler is tried again
 * `handlerRetries` times, and a stop lets the handlers of the batch that came finish (each tried
 * once) instead of dropping the rest. A `shared` poll asks for acknowledgement (`ack=on`): when
 * the server answers `ids`, the items whose handler ran are acknowledged after the batch
 * (`POST {route}/ack`), and an item whose last try failed is left to the server, which gives it to
 * another poll of the group after its lease; without `ids` such an item is lost (`error`). Gives back what stops it: no poll starts after it, the running one is
 * canceled and awaited, its handlers at most `stopTimeoutMs` (then logged once and left running).
 * Called from a handler of this consume, it stops the polls without waiting for that handler,
 * which would wait for itself; the batch ends as after any stop.
 */
function poll(
  client: HttpClient,
  route: string,
  channel: string,
  times: {
    readonly pollMs: number;
    readonly stopTimeoutMs: number;
    readonly handlerRetries: number;
  },
  handler: (data: unknown) => Promise<void>,
  query: PollQuery,
): () => Promise<void> {
  const isBroadcast = query.mode === 'broadcast';
  let cursor: string | undefined;
  let isStopped = false;
  /** Cancels the next poll planned on `backgroundWork`. */
  let cancelNext: StopWork | undefined;
  let running: Promise<void> | undefined;
  let controller: AbortController | undefined;
  /** Aborted by the stop: ends the waits between the tries of a failed `shared` handler. */
  const stopped = new AbortController();
  /** Marks the handlers of this consume, so a stop knows when it is called from one. */
  const scope = Symbol(channel);
  const call = (item: unknown): Promise<void> => handlerScope.run(scope, () => handler(item));

  const once = async (): Promise<void> => {
    controller = new AbortController();
    let body: unknown;
    try {
      const response = await client.get(route, {
        query: {
          ...query,
          after: isBroadcast ? cursor : undefined,
          ack: isBroadcast ? undefined : 'on',
        },
        signal: controller.signal,
      });
      body = response.body;
    } catch (e) {
      if (!isStopped) {
        log.warn('a hook channel could not be polled', e, { channel });
      }
      return;
    }
    // Whatever the server sent: `null`, a string or an object without a list is no answer.
    if (
      typeof body !== 'object' ||
      body === null ||
      !Array.isArray((body as Partial<HookPollResponse>).items)
    ) {
      log.warn('a hook channel answered without items', { channel });
      return;
    }
    const answer = body as HookPollResponse;
    const ids = isBroadcast ? undefined : idsOf(answer);
    const done: string[] = [];
    for (const [index, item] of answer.items.entries()) {
      if (isBroadcast) {
        if (isStopped) {
          return;
        }
        try {
          await call(item);
        } catch (e) {
          log.warn('a hook handler failed', e, { channel });
        }
        continue;
      }
      try {
        if (stopped.signal.aborted) {
          // A run with an aborted signal would not try the item at all.
          await call(item);
        } else {
          await retryTool.run(() => call(item), {
            times: times.handlerRetries,
            delayMs: HANDLER_RETRY_DELAY_MS,
            signal: stopped.signal,
            onRetry: ({ attempt, error }) => {
              log.warn('a hook handler failed; the item is tried again', error, {
                channel,
                attempt,
              });
            },
          });
        }
        const id = ids?.[index];
        if (id !== undefined) {
          done.push(id);
        }
      } catch (e) {
        if (ids === undefined) {
          log.error('a hook handler failed; the shared item is lost', e, { channel });
        } else {
          log.warn('a hook handler failed; the server gives the item again after its lease', e, {
            channel,
          });
        }
      }
    }
    if (done.length > 0 && query.group !== undefined) {
      const ack: HookAckRequest = { group: query.group, instance: query.instance, ids: done };
      try {
        await client.post(`${route}/ack`, ack);
      } catch (e) {
        // The items ran here; the server will give them again after their lease (a duplicate).
        log.warn('a hook poll could not be acknowledged; its items may come again', e, {
          channel,
          items: done.length,
        });
      }
    }
    if (isBroadcast && typeof answer.cursor === 'string') {
      cursor = answer.cursor;
    }
  };

  const next = (): void => {
    running = once()
      .catch((e: unknown) => {
        // `once` handles its failures; one it did not foresee must not end the process or stop
        // the polls.
        log.error('a hook poll failed', e, { channel });
      })
      .finally(() => {
        running = undefined;
        if (!isStopped) {
          // Planned on `backgroundWork`: unref'd on Node.js, due at the next tick on an isolate.
          // Not deferred work: a poll waiting on the server is idle, and the stop of the consume
          // already waits for a running one (`stopTimeoutMs`).
          cancelNext = backgroundWork.retryLater(
            'leyyo.http.HttpHookTransport.poll',
            times.pollMs,
            next,
          );
        }
      });
  };
  next();

  let stopping: Promise<void> | undefined;
  /** No poll starts after it; the running one is canceled. */
  const halt = (): void => {
    isStopped = true;
    stopped.abort();
    cancelNext?.();
    controller?.abort();
  };
  const stop = async (): Promise<void> => {
    halt();
    if (running === undefined) {
      return;
    }
    let limit: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((resolve) => {
      limit = setTimeout(() => {
        resolve('late');
      }, times.stopTimeoutMs);
    });
    try {
      // `once` catches every failure, so `running` never rejects.
      const ended = await Promise.race([running.then(() => 'ended' as const), late]);
      if (ended === 'late') {
        log.error('a hook handler did not end in time; the consume stopped without it', {
          channel,
          stopTimeoutMs: times.stopTimeoutMs,
        });
      }
    } finally {
      clearTimeout(limit);
    }
  };
  // A second stop waits for the first one, and logs nothing again. A stop from a handler of this
  // consume would wait for itself: it stops the polls and returns, and the poll ends after it.
  return () => {
    if (handlerScope.getStore() === scope) {
      halt();
      return Promise.resolve();
    }
    return (stopping ??= stop());
  };
}
