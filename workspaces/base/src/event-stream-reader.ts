/** One server-sent event as a client reads it. */
interface ServerSentEvent {
  /** The `id:` of the event, when it had one. */
  readonly id?: string;
  /** The `event:` of the event; `message` without one. */
  readonly event: string;
  /** The `data:` lines of the event, joined with a newline. */
  readonly data: string;
}

/** Reads the server-sent events of a body as they come (the `text/event-stream` format). */
export interface EventStreamReader {
  /**
   * The events of the body; comments (`: keep-alive`) are skipped, an event the body ends in the
   * middle of is dropped.
   * @param body The chunks of the answer as they come.
   * @param onRetry Called with the milliseconds of a `retry:` line.
   */
  read(
    body: AsyncIterable<Uint8Array>,
    onRetry: (ms: number) => void,
  ): AsyncGenerator<ServerSentEvent>;
}

class EventStreamReaderImpl implements EventStreamReader {
  async *read(
    body: AsyncIterable<Uint8Array>,
    onRetry: (ms: number) => void,
  ): AsyncGenerator<ServerSentEvent> {
    const decoder = new TextDecoder('utf-8');
    let rest = '';
    let data: string[] = [];
    let event: string | undefined;
    let id: string | undefined;
    for await (const chunk of body) {
      rest += decoder.decode(chunk, { stream: true });
      const lines = rest.split(/\r\n|\r(?!$)|\n/);
      // The last part may be a line the next chunk goes on with (or a `\r` before its `\n`).
      rest = lines.pop() ?? '';
      for (const line of lines) {
        if (line === '') {
          if (data.length > 0) {
            yield {
              ...(id === undefined ? {} : { id }),
              event: event ?? 'message',
              data: data.join('\n'),
            };
          }
          data = [];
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
    }
  }
}

/** The reader of server-sent events of the remote. */
export const eventStreamReader: EventStreamReader = new EventStreamReaderImpl();
