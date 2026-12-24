import { Readable } from './stream.js';

// TCP and TLS own their native write pumps but share writable stream state.
export class SocketStream extends Readable {
  constructor(options = {}) {
    super(options);
    this.writable = true;
    this.writableEnded = false;
    this.writableFinished = false;
    this.writableLength = 0;
    this.writableHighWaterMark = options.highWaterMark || 65536;
    this.writableCorked = 0;
    this.needDrain = false;
    this.output = [];
  }
  get writableNeedDrain() { return this.needDrain; }
  get readyState() {
    if (this.connecting) return 'opening';
    if (this.destroyed || (!this.readable && !this.writable)) return 'closed';
    if (!this.readable) return 'writeOnly';
    if (!this.writable) return 'readOnly';
    return 'open';
  }
  cork() { this.writableCorked++; }
  uncork() {
    if (this.writableCorked) this.writableCorked--;
    if (!this.writableCorked) this._resumeWrites();
  }
}
