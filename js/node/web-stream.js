// Pull-based byte streams used by Blob and HTTP bodies. A source is an async
// iterable so backpressure is retained until a reader requests the next chunk.
export class ByteStream {
  constructor(iterator) {
    this.iterator = iterator;
    this.locked = false;
    this.done = false;
  }
  getReader() {
    if (this.locked) throw new TypeError('ReadableStream is locked');
    this.locked = true;
    let released = false;
    const source = this;
    return {
      async read() {
        if (released) throw new TypeError('Reader has been released');
        if (source.done) return {done: true, value: undefined};
        const result = await source.iterator.next();
        if (result.done) source.done = true;
        return result;
      },
      async cancel(reason) { source.done = true; await source.iterator.return?.(reason); },
      releaseLock() { if (!released) { released = true; source.locked = false; } },
    };
  }
  async cancel(reason) {
    if (this.locked) throw new TypeError('ReadableStream is locked');
    this.done = true;
    await this.iterator.return?.(reason);
  }
  async *[Symbol.asyncIterator]() {
    const reader = this.getReader();
    try { for (;;) { const value = await reader.read(); if (value.done) return; yield value.value; } }
    finally { reader.releaseLock(); }
  }
  pipeThrough(transform) {
    if (!transform?.writable?.getWriter || !transform?.readable) throw new TypeError('Expected a readable/writable transform');
    const reader = this.getReader(), writer = transform.writable.getWriter();
    (async () => {
      try {
        for (;;) { const part = await reader.read(); if (part.done) break; await writer.write(part.value); }
        await writer.close();
      } catch (error) { await writer.abort(error); }
      finally { reader.releaseLock(); writer.releaseLock(); }
    })();
    return transform.readable;
  }
}

export function byteStream(bytes) {
  return new ByteStream((async function* () { if (bytes.length) yield bytes; })());
}
