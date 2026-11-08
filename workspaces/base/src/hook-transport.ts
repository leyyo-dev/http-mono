import { DeveloperError, logger, type HookTransport } from '@leyyo/core';
import type { HttpClient } from './client.ts';

/**
 * The answer of `GET {path}/{channel}?after=<cursor>`, the poll of `httpHookTransport`'s
 * `consume`: the items written to the channel after the cursor, oldest first, and the cursor to
 * ask with next time. Without a `cursor` the transport keeps the one it had.
 */
export interface HookPollResponse {
  readonly items: readonly unknown[];
  readonly cursor?: string;
}

/** Options of `httpHookTransport`. */
export interface HttpHookTransportOptions {
  /** The path the routes are under, below the client's `baseUrl`; `/leyyo/hooks` by default. */
  readonly path?: string;
  /** How long `consume` waits between two polls; 5000 ms by default. */
  readonly pollMs?: number;
}

const DEFAULT_PATH = '/leyyo/hooks';
const DEFAULT_POLL_MS = 5000;
/** `{area}.{event}` or `{area}.{command}`, each part in kebab-case (`sql.opened`). */
const CHANNEL = /^[a-z0-9]+(-[a-z0-9]+)*(\.[a-z0-9]+(-[a-z0-9]+)*)+$/;
const PATH = /^(\/[A-Za-z0-9._~-]+)+$/;

const log = logger.named('leyyo.http.hooks');

/**
 * The HTTP transport of hooks (leyyo/common-mono `docs/hooks.md`, section 3) over an `HttpClient`:
 * `send` is `POST {path}/{channel}`, `request` is `POST {path}/{channel}/request` with the answer
 * as its body, `consume` polls `GET {path}/{channel}?after=<cursor>` every `pollMs`, the server
 * answering a `HookPollResponse`. Failures of `send` and `request` are the client's own errors
 * (`HttpError` classes, `HttpClientNetworkError`, ...).
 *
 * The client is the application's and goes to a server of its own or of a third party; give it
 * `shouldSendCorrelationId: false` (`shouldPropagate` follows it), so the correlation id and the
 * baggage of the context that caused an event never leave with it.
 * @throws {DeveloperError} `leyyo.http.hook.invalid-options`.
 */
export function httpHookTransport(
  client: HttpClient,
  options: HttpHookTransportOptions = {},
): HookTransport {
  const path = (options.path ?? DEFAULT_PATH).replace(/\/+$/, '');
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  if (!PATH.test(path)) {
    throw new DeveloperError(
      'leyyo.http.hook.invalid-options',
      `path must be an absolute path without a query: ${options.path ?? ''}`,
      { option: 'path', value: options.path },
    );
  }
  if (!Number.isInteger(pollMs) || pollMs <= 0) {
    throw new DeveloperError(
      'leyyo.http.hook.invalid-options',
      'pollMs must be a positive integer of milliseconds',
      { option: 'pollMs', value: pollMs },
    );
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
    ): Promise<() => Promise<void>> {
      return Promise.resolve(poll(client, route(channel), channel, pollMs, handler));
    },
  };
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
      { channel },
    );
  }
  return channel;
}

/**
 * Polls the route at once and then `pollMs` after each poll ends, so polls never overlap. A
 * failed poll is logged and tried again with the same cursor; a failing handler is logged and the
 * next item goes on. Gives back what stops it: no poll starts after it, the running one is
 * canceled and awaited.
 */
function poll(
  client: HttpClient,
  route: string,
  channel: string,
  pollMs: number,
  handler: (data: unknown) => Promise<void>,
): () => Promise<void> {
  let cursor: string | undefined;
  let isStopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;
  let controller: AbortController | undefined;

  const once = async (): Promise<void> => {
    controller = new AbortController();
    let answer: HookPollResponse | undefined;
    try {
      const response = await client.get<HookPollResponse | undefined>(route, {
        query: { after: cursor },
        signal: controller.signal,
      });
      answer = response.body;
    } catch (e) {
      if (!isStopped) {
        log.warn('a hook channel could not be polled', { channel, cause: e });
      }
      return;
    }
    if (answer === undefined || !Array.isArray(answer.items)) {
      log.warn('a hook channel answered without items', { channel });
      return;
    }
    for (const item of answer.items) {
      if (isStopped) {
        return;
      }
      try {
        await handler(item);
      } catch (e) {
        log.warn('a hook handler failed', { channel, cause: e });
      }
    }
    if (typeof answer.cursor === 'string') {
      cursor = answer.cursor;
    }
  };

  const next = (): void => {
    running = once().finally(() => {
      running = undefined;
      if (!isStopped) {
        timer = setTimeout(next, pollMs);
        timer.unref();
      }
    });
  };
  next();

  return async () => {
    isStopped = true;
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    controller?.abort();
    await running;
  };
}
