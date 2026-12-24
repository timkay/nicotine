import { EventEmitter } from './events.js';
import { NodeError } from './errors.js';
import { connect } from './net-socket.js';

function destroySocket() { this.destroy(); }

// One active request per socket; only fully consumed responses can release a
// socket. Queuing at maxSockets is not implemented yet and fails explicitly.
export class Agent extends EventEmitter {
  constructor(options = {}) {
    super();
    this.options = {...options};
    this.keepAlive = !!options.keepAlive;
    this.maxSockets = options.maxSockets ?? Infinity;
    this.maxFreeSockets = options.maxFreeSockets ?? 256;
    this.sockets = Object.create(null);
    this.freeSockets = Object.create(null);
    this.protocol = 'http:';
    this.defaultPort = 80;
  }
  getName(options) {
    return JSON.stringify([options.host, options.port || this.defaultPort,
      options.localAddress || '', options.family || 0]);
  }
  createConnection(options) { return connect(options); }
  acquire(options) {
    if (options.protocol !== this.protocol)
      throw new NodeError('ERR_INVALID_PROTOCOL', 'Agent protocol differs from request');
    const key = this.getName(options);
    const free = this.freeSockets[key] || [];
    let socket;
    while (free.length && !socket) {
      const candidate = free.pop();
      if (!candidate.destroyed && !candidate.writableEnded && !candidate.readableEnded) socket = candidate;
      else candidate.destroy();
    }
    if (!free.length) delete this.freeSockets[key];
    if (socket) {
      socket.removeListener('data', destroySocket);
      socket.removeListener('end', destroySocket);
    }
    if (!socket) {
      if ((this.sockets[key]?.length ?? 0) >= this.maxSockets)
        throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', 'HTTP Agent request queue is not implemented');
      socket = this.createConnection({...this.options, ...options, allowHalfOpen: true});
      // Idle peer errors must discard a connection, never become an unhandled
      // emitter error after its request listeners have been detached.
      const remove = () => {
        this.removeSocket(socket, key);
        socket.removeListener('data', destroySocket);
        socket.removeListener('end', destroySocket);
        socket.removeListener('error', destroySocket);
        socket.removeListener('close', remove);
        socket.removeListener('agentRemove', remove);
      };
      socket.on('error', destroySocket);
      socket.on('close', remove);
      socket.on('agentRemove', remove);
    }
    (this.sockets[key] ||= []).push(socket);
    return {socket, key};
  }
  removeSocket(socket, key) {
    for (const pool of [this.sockets, this.freeSockets]) {
      const list = pool[key];
      if (!list) continue;
      const index = list.indexOf(socket);
      if (index !== -1) list.splice(index, 1);
      if (!list.length) delete pool[key];
    }
  }
  release(socket, key, reusable) {
    this.removeSocket(socket, key);
    const free = this.freeSockets[key] || [];
    if (!this.keepAlive || !reusable || socket.destroyed || socket.writableEnded || socket.readableEnded || free.length >= this.maxFreeSockets) {
      socket.destroy();
      return;
    }
    free.push(socket);
    socket.on('data', destroySocket);
    socket.on('end', destroySocket);
    this.freeSockets[key] = free;
    this.emit('free', socket);
  }
  destroy() {
    const sockets = new Set([...Object.values(this.sockets), ...Object.values(this.freeSockets)].flat());
    this.sockets = Object.create(null);
    this.freeSockets = Object.create(null);
    for (const socket of sockets) socket.destroy();
  }
}
