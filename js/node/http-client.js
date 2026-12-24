import { connect as connectTCP } from './net-socket.js';
import { Agent } from './http-agent.js';
import { Buffer } from './buffer.js';
import { NodeError } from './errors.js';
import { invalid } from './http-parser.js';
import { OutgoingMessage, incoming, emitError } from './http-message.js';

export function requestOptions(input, options, callback, protocol) {
  if (typeof options === 'function') { callback = options; options = {}; }
  let target = {};
  if (typeof input === 'string' || input?.href) {
    const match = String(input.href || input).match(/^(https?:)\/\/(\[[^\]]+\]|[^\/:?#@]+)(?::(\d+))?([^#]*)(?:#.*)?$/);
    if (!match) throw new NodeError('ERR_INVALID_URL', String(input));
    target = {protocol: match[1], hostname: match[2].replace(/^\[|\]$/g, ''), port: match[3] || undefined,
      path: (match[4].startsWith('?') ? '/' : '') + (match[4] || '/')};
  } else target = {...input};
  const value = {...target, ...options};
  if (value.protocol && value.protocol !== protocol) throw new NodeError('ERR_INVALID_PROTOCOL', value.protocol);
  value.protocol = protocol; value.port = Number(value.port || (protocol === 'https:' ? 443 : 80));
  value.host = value.hostname || value.host || 'localhost'; value.path ||= '/'; value.method = String(value.method || 'GET').toUpperCase();
  if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(value.method) || /[^\x21-\xff]/.test(value.path)) throw invalid('Invalid HTTP method/path');
  if (value.agent && !(value.agent instanceof Agent)) throw new TypeError('agent must be an HTTP Agent or false');
  return {options: value, callback};
}

export class ClientRequest extends OutgoingMessage {
  constructor(options, callback, connect = connectTCP) {
    super();
    Object.assign(this, {method: options.method, path: options.path, host: options.host, protocol: options.protocol});
    this.agent = options.agent || null;
    const host = options.host.includes(':') ? '[' + options.host + ']' : options.host;
    this.setHeader('Host', host + (options.port === (options.protocol === 'https:' ? 443 : 80) ? '' : ':' + options.port));
    if (options.auth) this.setHeader('Authorization', 'Basic ' + Buffer.from(options.auth).toString('base64'));
    for (const [key, value] of Object.entries(options.headers || {})) this.setHeader(key, value);
    if (callback) this.once('response', callback);
    const allocation = this.agent?.acquire(options);
    const socket = allocation?.socket || connect({...options, allowHalfOpen: true});
    this._attachSocket(socket);
    const onClose = () => { this.destroyed = true; this.emit('close'); };
    const detach = incoming(socket, {response: true, method: this.method, limit: options.maxHeaderSize,
      onMessage: response => {
        this.res = response; response.req = this;
        if (response.statusCode === 101) return 'upgrade';
        if (this.agent) response.once('end', () => socket.loop.defer(() => {
          detach();
          socket.removeListener('drain', this._onDrain);
          socket.removeListener('close', onClose);
          const reusable = this.writableFinished && response.complete && !response.parser.extraBytes &&
            response.httpVersion === '1.1' && !/(^|,)\s*close\s*(,|$)/i.test(response.headers.connection || '') &&
            String(this.getHeader('connection')).toLowerCase() !== 'close';
          this.agent.release(socket, allocation.key, reusable);
          this.destroyed = true;
          this.emit('close');
        }));
        if (!this.emit('response', response)) response.resume();
      },
      onInformation: head => { if (head.statusCode === 100) this.emit('continue'); this.emit('information', head); },
      onUpgrade: (_kind, response, head) => {
        socket.removeListener('drain', this._onDrain);
        socket.removeListener('close', onClose);
        if (this.agent) socket.emit('agentRemove');
        if (!this.emit('upgrade', response, socket, head)) socket.destroy();
      },
      onError: error => emitError(this, error),
      onComplete: () => { if (!this.agent) socket.end(); }});
    socket.on('close', onClose);
    socket.loop.defer(() => this.emit('socket', socket));
  }
}

export function request(input, options, callback, defaultAgent) {
  const parsed = requestOptions(input, options, callback, 'http:');
  if (parsed.options.agent === undefined) parsed.options.agent = defaultAgent;
  return new ClientRequest(parsed.options, parsed.callback);
}
export function get(...args) { const req = request(...args); req.end(); return req; }
