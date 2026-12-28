import { Config, Field } from '@leyyo/core';
import {
  checkMaxResponseBytes,
  checkOptions,
  checkStreamIdleTimeout,
  DEFAULT_MAX_RESPONSE_BYTES,
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
} from '../provider.ts';
import { FQN } from '../leyyo/namespace.ts';

/**
 * Defaults of every `HttpClient` from the environment (`HTTP_CLIENT_*`), the last level after the
 * request, the client and the provider's `.client({ ... })`: a value given in code always wins.
 * Invalid values fail the config load.
 */
@Config(FQN, {
  prefix: 'HTTP_CLIENT',
  validate: (values) => {
    const warnMs = values['warnMs'] as number | undefined;
    const errorMs = values['errorMs'] as number | undefined;
    checkOptions(values['timeoutMs'] as number | undefined, {
      ...(warnMs === undefined ? {} : { warnMs }),
      ...(errorMs === undefined ? {} : { errorMs }),
    });
    checkMaxResponseBytes(values['maxResponseBytes'] as number);
    checkStreamIdleTimeout(values['streamIdleTimeoutMs'] as number);
    return true;
  },
})
export class HttpClientDefaultConfig {
  /**
   * Timeout of a request whose request, client and provider give none (`HTTP_CLIENT_TIMEOUT_MS`);
   * left out, such a request fails with `leyyo.http.client.missing-timeout`.
   */
  @Field('leyyo.core.Integer | undefined')
  timeoutMs: number | undefined;
  /**
   * The most bytes of an answer's body a request reads (`HTTP_CLIENT_MAX_RESPONSE_BYTES`); 10 MiB
   * by default.
   */
  @Field('leyyo.core.Integer')
  maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES;
  /**
   * The longest wait for the next chunk of the body of `stream`
   * (`HTTP_CLIENT_STREAM_IDLE_TIMEOUT_MS`); 60 seconds by default, `0` waits without a limit.
   */
  @Field('leyyo.core.Integer')
  streamIdleTimeoutMs = DEFAULT_STREAM_IDLE_TIMEOUT_MS;
  /** A request at or above it is graded `warn` (`HTTP_CLIENT_WARN_MS`); left out: never. */
  @Field('leyyo.core.Integer | undefined')
  warnMs: number | undefined;
  /** A request at or above it is graded `error` (`HTTP_CLIENT_ERROR_MS`); left out: never. */
  @Field('leyyo.core.Integer | undefined')
  errorMs: number | undefined;
}
