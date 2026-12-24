import { Server as TCPServer } from './net.js';
import { TLSSocket, connect, contextOptions } from './tls-socket.js';
import { EventEmitter } from './events.js';
import { asBytes } from './data.js';
import { createContext } from '../network/tls/adapter.js';

export { TLSSocket, connect };

export function createSecureContext(options = {}) {
  // Packages can prepare optional TLS configuration while serving plaintext.
  // Keep native contexts unallocated until a session actually needs them;
  // each backend still validates all options when that context is created.
  const settings = {...options};
  const snapshot = value => typeof value === 'string' ? value : new Uint8Array(asBytes(value));
  for (const name of ['cert', 'key', 'ca']) {
    if (settings[name] !== undefined)
      settings[name] = Array.isArray(settings[name]) ? settings[name].map(snapshot) : snapshot(settings[name]);
  }
  const contexts = new Map();
  let closed = false;
  return {
    createSession(hostname, server = false) {
      if (closed) throw Error('TLS context is closed');
      if (!contexts.has(server)) contexts.set(server, createContext(settings, server));
      return contexts.get(server).createSession(hostname);
    },
    close() {
      if (closed) return;
      closed = true;
      for (const context of contexts.values()) context.close();
      contexts.clear();
    },
  };
}

export class Server extends EventEmitter {
  constructor(options, listener) {
    super();
    this.context = createContext(contextOptions(options), true);
    this.tcp = new TCPServer(options, raw => {
      let socket;
      try { socket = new TLSSocket(raw, {...options, isServer: true, secureContext: this.context}); }
      catch (error) { raw.destroy(); this.emit('tlsClientError', error, raw); return; }
      socket.on('error', error => { if (socket.secureConnecting) this.emit('tlsClientError', error, socket); });
      socket.once('secure', () => this.emit('secureConnection', socket));
    });
    this.tcp.on('error', error => { if (!this.emit('error', error)) throw error; });
    this.tcp.on('close', () => this.emit('close'));
    this.tcp.on('listening', () => this.emit('listening'));
    if (listener) this.on('secureConnection', listener);
  }
  listen(...args) { this.tcp.listen(...args); return this; }
  address() { return this.tcp.address(); }
  get listening() { return this.tcp.listening; }
  close(callback) { if (callback) this.once('close', callback); this.tcp.close(); this.context.close(); return this; }
}
export function createServer(options, listener) { return new Server(options, listener); }
export default {connect, createServer, createSecureContext, TLSSocket, Server};
