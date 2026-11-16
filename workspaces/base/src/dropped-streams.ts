/**
 * Ends the request of a stream whose body was dropped before its end (never read, or left in the
 * middle), once the body is collected: only the request's signal frees the connection of a body
 * nobody reads.
 */
export interface DroppedStreams {
  /** Ends the request (`ended.abort()`) once `body` is collected before `settle`. */
  watch(body: object, ended: AbortController): void;
  /** The body ended (read whole, failed or broken off): its request is no longer ended for it. */
  settle(body: object, ended: AbortController): void;
  /**
   * Only for tests: does what the collection of `body` does, at once.
   * @returns Whether `body` was still watched; `false` once it settled.
   */
  $testCollect(body: object): boolean;
}

class DroppedStreamsImpl implements DroppedStreams {
  private readonly _registry = new FinalizationRegistry<AbortController>((ended) => {
    this._collected(ended);
  });
  /** The watched bodies, for `$testCollect`; weak, so it holds none of them. */
  private readonly _watched = new WeakMap<object, AbortController>();

  watch(body: object, ended: AbortController): void {
    this._watched.set(body, ended);
    this._registry.register(body, ended, ended);
  }

  settle(body: object, ended: AbortController): void {
    this._watched.delete(body);
    this._registry.unregister(ended);
  }

  $testCollect(body: object): boolean {
    const ended = this._watched.get(body);
    if (ended === undefined) {
      return false;
    }
    this.settle(body, ended);
    this._collected(ended);
    return true;
  }

  /** A watched body was collected: its request ends. */
  private _collected(ended: AbortController): void {
    ended.abort();
  }
}

/** The dropped streams of the package (not exported from it). */
export const droppedStreams: DroppedStreams = new DroppedStreamsImpl();
