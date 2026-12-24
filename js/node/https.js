import * as tls from './tls.js';
import { Server as HTTPServer } from './http.js';
import { Agent as HTTPAgent } from './http-agent.js';
import { request as clientRequest } from './https-client.js';

export class Agent extends HTTPAgent {
  constructor(options = {}) {
    super(options);
    this.protocol = 'https:';
    this.defaultPort = 443;
    this.identities = new WeakMap();
    this.nextIdentity = 1;
  }
  getName(options) {
    // Include certificate bytes, plus context/callback identity. Never reuse
    // a connection across different effective trust settings.
    const security = ['servername', 'cert', 'key', 'ca', 'caFile',
      'rejectUnauthorized', 'requestCert', 'secureContext', 'checkServerIdentity'];
    const values = security.map(name => {
      const value = options[name] ?? this.options[name];
      if (['cert', 'key', 'ca'].includes(name) && value && typeof value === 'object')
        return JSON.stringify(value);
      if (value && (typeof value === 'object' || typeof value === 'function')) {
        if (!this.identities.has(value)) this.identities.set(value, this.nextIdentity++);
        return ['identity', this.identities.get(value)];
      }
      return value;
    });
    return super.getName(options) + JSON.stringify(values);
  }
  createConnection(options) { return tls.connect(options); }
}

export class Server extends HTTPServer {
  constructor(options, callback) { super(options, callback, tls); }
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
  request, get, createServer, Server, Agent};
