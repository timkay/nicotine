import { EventEmitter } from '../../events.js';
import { StringDecoder } from '../../string-decoder.js';
import { register } from '../registry.js';

// Non-terminal line reading. Terminal editing and the promises API are not implemented.
export class Interface extends EventEmitter {
  constructor(input, output, completer, terminal) {
    super();
    const options = input && input.input ? input : {input, output, completer, terminal};
    this.input = options.input;
    this.output = options.output;
    this.terminal = options.terminal ?? !!options.output?.isTTY;
    if (!this.input || typeof this.input.on !== 'function') throw new TypeError('input must be a readable stream');
    if (this.terminal) throw new Error('readline terminal mode is not supported');
    this.crlfDelay = Math.max(options.crlfDelay || 100, 100);
    this._decoder = new StringDecoder('utf8');
    this._line = '';
    this._crTime = 0;
    this._onData = chunk => this._consume(this._decoder.write(chunk));
    this._onEnd = () => {
      this._consume(this._decoder.end());
      if (this._line) { const line = this._line; this._line = ''; this.emit('line', line); }
      this.close();
    };
    this._onError = error => this.emit('error', error);
    this.input.on('data', this._onData);
    this.input.on('end', this._onEnd);
    this.input.on('error', this._onError);
    this.input.resume();
  }
  _consume(text) {
    if (this._crTime && text.startsWith('\n') && Date.now() - this._crTime <= this.crlfDelay) text = text.slice(1);
    this._crTime = 0;
    let start = 0;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (c !== '\r' && c !== '\n') continue;
      const line = this._line + text.slice(start, i);
      this._line = '';
      if (c === '\r') {
        if (text[i + 1] === '\n') i++;
        else if (i === text.length - 1) this._crTime = Date.now();
      }
      start = i + 1;
      this.emit('line', line);
    }
    this._line += text.slice(start);
  }
  pause() { if (!this.paused) { this.paused = true; this.input.pause(); this.emit('pause'); } return this; }
  resume() { if (this.paused) { this.paused = false; this.input.resume(); this.emit('resume'); } return this; }
  close() {
    if (this.closed) return;
    this.pause(); this.closed = true;
    this.input.removeListener('data', this._onData);
    this.input.removeListener('end', this._onEnd);
    this.input.removeListener('error', this._onError);
    this.emit('close');
  }
}
export function createInterface(input, output, completer, terminal) { return new Interface(input, output, completer, terminal); }
const api = {Interface, createInterface};
export default api;
register('readline', api);
