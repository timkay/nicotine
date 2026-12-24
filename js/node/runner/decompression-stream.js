// The synchronous codecs operate on complete members. Collect input
// until close, then deliver the decoded bytes through a pull-based stream.
import {ByteStream} from '../web-stream.js';
import {Buffer} from '../buffer.js';
import {gunzipSync, inflateSync, inflateRawSync} from './modules/zlib.js';

export class DecompressionStream {
  constructor(format) {
    const codecs = {gzip: gunzipSync, deflate: inflateSync, 'deflate-raw': inflateRawSync};
    const codec = codecs[format];
    if (!codec) throw new TypeError('Unsupported compression format');
    let resolve, reject, closed = false, locked = false;
    const completed = new Promise((yes, no) => { resolve = yes; reject = no; });
    completed.catch(() => {});
    const chunks = [];
    this.readable = new ByteStream((async function* () { const output = await completed; if (output.length) yield output; })());
    this.writable = {
      get locked() { return locked; },
      getWriter() {
        if (locked) throw new TypeError('WritableStream is locked');
        locked = true;
        let released = false;
        const check = () => { if (released || closed) throw new TypeError('WritableStream is closed'); };
        return {
          async write(chunk) { check(); chunks.push(Buffer.from(chunk)); },
          async close() {
            check(); closed = true;
            try { resolve(codec(Buffer.concat(chunks))); } catch (error) { reject(error); throw error; }
          },
          async abort(error) { if (!closed) { closed = true; reject(error); } },
          releaseLock() { released = true; locked = false; },
        };
      },
    };
  }
}
