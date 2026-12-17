import { callParams } from './call-params.ts';
import { HttpClientResponseTooLargeError } from './errors/http-client-response-too-large.error.ts';

/** One server-sent event as a client reads it. */
interface ServerSentEvent {
  /** The `id:` of the event, when it had one. */
  readonly id?: string;
  /** The `event:` of the event; `message` without one. */
  readonly event: string;
  /** The `data:` lines of the event, joined with a newline. */
  readonly data: string;
}

/**
 * The most characters of one event (its lines together) or of one line: a server that sends a line
 * without an end, or an event that never ends, cannot fill the memory. 1 MiB.
 */
const EVENT_STREAM_MAX_EVENT_CHARS = 1_048_576;

/**
 * Reads the server-sent events of a body as they come (the `text/event-stream` format).
 * @see HTML Living Standard (Server-Sent Events)
 */
export interface EventStreamReader {
  /**
   * The events of the body; comments (`: keep-alive`) are skipped, an event the body ends in the
   * middle of is dropped. Each chunk is scanned once, from where the last one ended.
   * @param body The chunks of the answer as they come.
   * @param onRetry Called with the milliseconds of a `retry:` line.
   * @param params `{ method, url }` of the request, for the error of an event that is too large.
   * @throws {HttpClientResponseTooLargeError} A line or an event of more than
   * `EVENT_STREAM_MAX_EVENT_CHARS` characters.
   */
  read(
    body: AsyncIterable<Uint8Array>,
    onRetry: (ms: number) => void,
    params?: Readonly<Record<string, string>>,
  ): AsyncGenerator<ServerSentEvent>;
}

class EventStreamReaderImpl implements EventStreamReader {
  async *read(
    body: AsyncIterable<Uint8Array>,
    onRetry: (ms: number) => void,
    params: Readonly<Record<string, string>> = {},
  ): AsyncGenerator<ServerSentEvent> {
    const decoder = new TextDecoder('utf-8');
    const tooLarge = (): HttpClientResponseTooLargeError =>
      new HttpClientResponseTooLargeError(
        callParams.of({ ...params, limitBytes: EVENT_STREAM_MAX_EVENT_CHARS }),
      );
    // The start of a line whose end has not come yet, in pieces: joined only once it ends, so a
    // long line that comes in many chunks is neither copied nor searched again with each chunk.
    let pending: string[] = [];
    let pendingSize = 0;
    // The last piece ended in a `\r`: a line ended there, and a `\n` that starts the next is its.
    let isAfterCr = false;
    let data: string[] = [];
    let size = 0;
    let event: string | undefined;
    let id: string | undefined;
    for await (const chunk of body) {
      const text = decoder.decode(chunk, { stream: true });
      let start = isAfterCr && text.startsWith('\n') ? 1 : 0;
      isAfterCr = false;
      // The next `\n` and `\r` from `start`, searched again only once passed (-1: none is left).
      let lf = text.indexOf('\n', start);
      let cr = text.indexOf('\r', start);
      for (;;) {
        if (lf !== -1 && lf < start) {
          lf = text.indexOf('\n', start);
        }
        if (cr !== -1 && cr < start) {
          cr = text.indexOf('\r', start);
        }
        const end = cr !== -1 && (lf === -1 || cr < lf) ? cr : lf;
        if (end === -1) {
          break;
        }
        let line = text.slice(start, end);
        if (pending.length > 0) {
          line = pending.join('') + line;
          pending = [];
          pendingSize = 0;
        }
        if (text[end] === '\r') {
          if (end === text.length - 1) {
            isAfterCr = true;
            start = end + 1;
          } else {
            start = text[end + 1] === '\n' ? end + 2 : end + 1;
          }
        } else {
          start = end + 1;
        }
        if (line === '') {
          if (data.length > 0) {
            yield {
              ...(id === undefined ? {} : { id }),
              event: event ?? 'message',
              data: data.join('\n'),
            };
          }
          data = [];
          size = 0;
          event = undefined;
          id = undefined;
          continue;
        }
        if (line.startsWith(':')) {
          continue;
        }
        const at = line.indexOf(':');
        const field = at < 0 ? line : line.slice(0, at);
        const raw = at < 0 ? '' : line.slice(at + 1);
        const value = raw.startsWith(' ') ? raw.slice(1) : raw;
        switch (field) {
          case 'data':
            size += value.length + 1;
            if (size > EVENT_STREAM_MAX_EVENT_CHARS) {
              throw tooLarge();
            }
            data.push(value);
            break;
          case 'event':
            event = value;
            break;
          case 'id':
            if (!value.includes('\0')) {
              id = value;
            }
            break;
          case 'retry':
            if (/^\d+$/.test(value)) {
              onRetry(Number(value));
            }
            break;
          default:
            break;
        }
      }
      // Only the line the next chunk goes on with is kept; the lines read are gone.
      if (start < text.length) {
        pending.push(text.slice(start));
        pendingSize += text.length - start;
        if (pendingSize > EVENT_STREAM_MAX_EVENT_CHARS) {
          throw tooLarge();
        }
      }
    }
  }
}

/** The reader of server-sent events of the remote. */
export const eventStreamReader: EventStreamReader = new EventStreamReaderImpl();
