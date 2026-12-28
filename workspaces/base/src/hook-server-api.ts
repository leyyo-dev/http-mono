import { Field, Fqn, Input, Output } from '@leyyo/core';
import { Body, contract, Get, HttpApi, Path, Post, Query, Status } from '@leyyo/common-http';
import type { HookAckRequest, HookPollResponse } from './hook-transport.ts';
import { FQN } from './leyyo/namespace.ts';

/** An event or a request of a channel. */
export class HookMessageInput {
  /** `{area}.{event}` in kebab-case: `sql.opened`. */
  @Path()
  @Field('leyyo.core.PlainText')
  channel!: string;
  /** The body as it came: signed messages are checked over it (`hubSigning` of `@leyyo/core`). */
  @Body({ whole: true })
  @Field('unknown')
  data!: unknown;
}

/** A poll of a channel, as `consume` of `httpHookTransport` sends it. */
export class HookPollInput {
  @Path()
  @Field('leyyo.core.PlainText')
  channel!: string;
  /** `broadcast`: the items after `after`; `shared` (without one): those handed to this instance. */
  @Query()
  @Field("'shared' | 'broadcast' | undefined")
  mode?: 'shared' | 'broadcast';
  /** The service. */
  @Query()
  @Field('leyyo.core.PlainText | undefined')
  group?: string;
  /** The pod. */
  @Query()
  @Field('leyyo.core.PlainText | undefined')
  instance?: string;
  /** The cursor of the last answer; only of a `broadcast` poll. */
  @Query()
  @Field('leyyo.core.PlainText | undefined')
  after?: string;
  /** The caller acknowledges what it handled; only of a `shared` poll. */
  @Query()
  @Field("'on' | undefined")
  ack?: 'on';
}

/** The delivery ids of the items whose handler ran. */
export class HookAckInput implements HookAckRequest {
  @Path()
  @Field('leyyo.core.PlainText')
  channel!: string;
  @Body()
  @Field('leyyo.core.PlainText')
  group!: string;
  @Body()
  @Field('leyyo.core.PlainText')
  instance!: string;
  @Body()
  @Field('leyyo.core.PlainText[]')
  ids!: readonly string[];
}

/** The answer of a poll (`HookPollResponse`). */
class HookPollResponseDto implements HookPollResponse {
  @Field('unknown[]')
  items!: readonly unknown[];
  @Field('leyyo.core.PlainText | undefined')
  cursor?: string;
  @Field('leyyo.core.PlainText[] | undefined')
  ids?: readonly string[];
}

/**
 * The routes of a hook server, the other side of `httpHookTransport` (leyyo/common-mono
 * `docs/hooks.md`, section 3): a central application sends what changes for a service (its log
 * levels, its config values) over them when no broker is there. An application of any namespace
 * serves them under `/leyyo/hooks`:
 * `@Fqn('velo.panel.HookController') @Controller() class HookController extends HookServerApi`.
 * Whoever reaches them can command the services, so the controller carries the application's own
 * authentication; the contract has none.
 */
@Fqn(FQN)
@HttpApi('/leyyo/hooks')
export class HookServerApi {
  /** Takes an event of a service (204). */
  @Post('/:channel')
  @Input(HookMessageInput)
  @Output('undefined')
  send(input: HookMessageInput): Promise<void> {
    return contract(input);
  }

  /** Answers a request of a service; the answer is the body (200). */
  @Post('/:channel/request')
  @Status(200)
  @Input(HookMessageInput)
  @Output('unknown')
  request(input: HookMessageInput): Promise<unknown> {
    return contract(input);
  }

  /** The items of the channel for this poll. */
  @Get('/:channel')
  @Input(HookPollInput)
  @Output(HookPollResponseDto)
  poll(input: HookPollInput): Promise<HookPollResponse> {
    return contract(input);
  }

  /**
   * Keeps the items from the other instances of the group (204). Called only for a poll answered
   * with `ids`: a server that never answers them does not override it.
   */
  @Post('/:channel/ack')
  @Input(HookAckInput)
  @Output('undefined')
  ack(input: HookAckInput): Promise<void> {
    return contract(input);
  }
}
