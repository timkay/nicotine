import * as net from './net.js';
import { EventEmitter } from './events.js';
import { Agent } from './http-agent.js';
import { maxHeaderSize } from './http-parser.js';
import { IncomingMessage, OutgoingMessage, STATUS_CODES, incoming, emitError } from './http-message.js';
import { ClientRequest, request as clientRequest } from './http-client.js';

export { Agent, maxHeaderSize, IncomingMessage, OutgoingMessage, STATUS_CODES, ClientRequest };
export { requestOptions } from './http-client.js';

// Standard parser method names, matching Node's http.METHODS export.
export const METHODS = [
  'ACL', 'BIND', 'CHECKOUT', 'CONNECT', 'COPY', 'DELETE', 'GET', 'HEAD',
  'LINK', 'LOCK', 'M-SEARCH', 'MERGE', 'MKACTIVITY', 'MKCALENDAR', 'MKCOL',
  'MOVE', 'NOTIFY', 'OPTIONS', 'PATCH', 'POST', 'PROPFIND', 'PROPPATCH',
  'PURGE', 'PUT', 'REBIND', 'REPORT', 'SEARCH', 'SOURCE', 'SUBSCRIBE',
  'TRACE', 'UNBIND', 'UNLINK', 'UNLOCK', 'UNSUBSCRIBE',
];

export class ServerResponse extends OutgoingMessage {
  constructor(req) {
    super(req.socket); this.req = req; this.statusCode = 200; this.sendDate = true;
    this.socket.on('close', () => { this.destroyed = true; this.emit('close'); });
  }
  writeHead(code, message, headers) {
    if (typeof message === 'object') { headers = message; message = undefined; }
    this.statusCode = code; this.statusMessage = message;
    for (const [key, value] of Object.entries(headers || {})) this.setHeader(key, value);
    this._sendHead(true); return this;
  }
  writeContinue(callback) { this.socket.write('HTTP/1.1 100 Continue\r\n\r\n', callback); }
}

export class Server extends EventEmitter {
  constructor(options = {}, listener, transport = net) {
    super();
    if (typeof options === 'function') { listener = options; options = {}; }
    this.connections = new Set();
    this.transport = transport.createServer({...options, allowHalfOpen: true}, socket => {
      this.connections.add(socket); socket.on('close', () => this.connections.delete(socket));
      this.emit('connection', socket);
      incoming(socket, {limit: options.maxHeaderSize,
        onError: error => this.emit('clientError', error, socket),
        onUpgrade: (kind, req, head) => {
          req.upgrade = true;
          if (!this.emit(kind, req, socket, head)) socket.destroy();
        },
        onMessage: req => {
          if (req.method === 'CONNECT') return 'connect';
          if (req.headers.upgrade && /(?:^|,)\s*upgrade\s*(?:,|$)/i.test(req.headers.connection || '')) return 'upgrade';
          const res = new ServerResponse(req);
          if (req.headers.expect?.toLowerCase() === '100-continue') {
            if (this.listenerCount('checkContinue')) { this.emit('checkContinue', req, res); return; }
            res.writeContinue();
          } else if (req.headers.expect) { res.writeHead(417); res.end(); return; }
          this.emit('request', req, res);
        }});
    });
    for (const name of ['listening', 'close', 'tlsClientError']) this.transport.on(name, (...args) => this.emit(name, ...args));
    this.transport.on('error', error => emitError(this, error));
    if (listener) this.on('request', listener);
  }
  listen(...args) { this.transport.listen(...args); return this; }
  address() { return this.transport.address(); }
  get listening() { return this.transport.listening; }
  close(callback) { if (callback) this.once('close', callback); this.transport.close(); return this; }
  closeAllConnections() { for (const socket of this.connections) socket.destroy(); }
}

export function createServer(options, callback) { return new Server(options, callback); }
// Keep NodeBox's default connections short-lived. Applications can replace
// each protocol's agent independently, including enabling keep-alive.
export let globalAgent = new Agent();
export function request(input, options, callback) {
  return clientRequest(input, options, callback, globalAgent);
}
export function get(...args) {
  const req = request(...args);
  req.end();
  return req;
}
export default {
  get globalAgent() { return globalAgent; },
  set globalAgent(agent) { globalAgent = agent; },
  request, get, createServer, Agent, Server, ClientRequest, IncomingMessage, ServerResponse, OutgoingMessage, METHODS, STATUS_CODES, maxHeaderSize};
