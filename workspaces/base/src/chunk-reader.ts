/** Joins the chunks of a body. */
export interface ChunkReader {
  /** Reads every chunk of `source` and gives them back as one array of bytes. */
  readAll(source: AsyncIterable<Uint8Array> | Iterable<Uint8Array>): Promise<Uint8Array>;
  /** The chunks as one array of bytes; `size` is their length together. */
  join(chunks: readonly Uint8Array[], size: number): Uint8Array;
}

class ChunkReaderImpl implements ChunkReader {
  async readAll(source: AsyncIterable<Uint8Array> | Iterable<Uint8Array>): Promise<Uint8Array> {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of source) {
      chunks.push(chunk);
      size += chunk.length;
    }
    return this.join(chunks, size);
  }

  join(chunks: readonly Uint8Array[], size: number): Uint8Array {
    const whole = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) {
      whole.set(chunk, at);
      at += chunk.length;
    }
    return whole;
  }
}

/** The chunk reader of the package (not exported from it). */
export const chunkReader: ChunkReader = new ChunkReaderImpl();
