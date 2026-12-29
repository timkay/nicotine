// DNS A queries for the promise-based Resolver. Unlike lookup(), these query a
// DNS server directly and do not consult the hosts file or NSS providers.
import {Buffer} from '../buffer.js';
import {createSocket} from '../dgram.js';
import {isIPv4, isIPv6} from '../../network/ip.js';
import { requireBuiltin } from './cjs.js';
import {setTimeout, clearTimeout} from './modules/timers.js';
import {randomBytes} from './modules/crypto.js';
import {systemDnsServers} from '../../network/adapter/adapter.js';

function dnsError(code, hostname) {
  const error = Error(`queryA ${code} ${hostname}`);
  error.code = code; error.syscall = 'queryA'; error.hostname = hostname;
  return error;
}

function systemServers() {
  try {
    if (systemDnsServers) return systemDnsServers();
    return requireBuiltin('fs').readFileSync('/etc/resolv.conf', 'utf8').split(/\r?\n/)
      .map(line => /^\s*nameserver\s+(\S+)/.exec(line)?.[1])
      .filter(value => value && (isIPv4(value) || isIPv6(value)));
  } catch { return []; }
}

function serverAddress(value) {
  if (isIPv4(value) || isIPv6(value)) return {address: value, port: 53};
  const match = /^\[([^\]]+)\]:(\d+)$/.exec(value) || /^(\d+\.\d+\.\d+\.\d+):(\d+)$/.exec(value);
  if (!match || !(isIPv4(match[1]) || isIPv6(match[1])) || +match[2] < 1 || +match[2] > 65535)
    throw new TypeError('Invalid DNS server address');
  return {address: match[1], port: +match[2]};
}

function queryPacket(hostname, id) {
  const labels = hostname.replace(/\.$/, '').split('.');
  if (!labels.length || labels.some(label => !label || label.length > 63 || !/^[\x21-\x7e]+$/.test(label)))
    throw dnsError('EBADNAME', hostname);
  const name = [];
  for (const label of labels) { name.push(label.length, ...Buffer.from(label, 'ascii')); }
  if (name.length > 253) throw dnsError('EBADNAME', hostname);
  const packet = Buffer.alloc(12 + name.length + 5);
  packet.writeUInt16BE(id, 0); packet.writeUInt16BE(0x100, 2); packet.writeUInt16BE(1, 4);
  packet.set(name, 12); packet.writeUInt16BE(1, 13 + name.length); packet.writeUInt16BE(1, 15 + name.length);
  return packet;
}

function skipName(data, offset) {
  while (true) {
    if (offset >= data.length) throw Error('short DNS name');
    const length = data[offset++];
    if (!length) return offset;
    if ((length & 0xc0) === 0xc0) { if (offset >= data.length) throw Error('short DNS pointer'); return offset + 1; }
    if (length > 63 || offset + length > data.length) throw Error('invalid DNS name');
    offset += length;
  }
}

function readReply(data, id, hostname, ttl) {
  if (data.length < 12 || data.readUInt16BE(0) !== id || !(data[2] & 0x80)) return null;
  const flags = data.readUInt16BE(2), rcode = flags & 15;
  if (rcode) throw dnsError(rcode === 3 ? 'ENOTFOUND' : 'ESERVFAIL', hostname);
  if (flags & 0x0200) throw dnsError('EBADRESP', hostname);
  let offset = 12;
  for (let i = 0; i < data.readUInt16BE(4); i++) { offset = skipName(data, offset) + 4; if (offset > data.length) throw Error('short DNS question'); }
  const result = [];
  for (let i = 0; i < data.readUInt16BE(6); i++) {
    offset = skipName(data, offset);
    if (offset + 10 > data.length) throw Error('short DNS record');
    const type = data.readUInt16BE(offset), klass = data.readUInt16BE(offset + 2);
    const lifetime = data.readUInt32BE(offset + 4), length = data.readUInt16BE(offset + 8);
    offset += 10;
    if (offset + length > data.length) throw Error('short DNS record data');
    if (type === 1 && klass === 1 && length === 4) {
      const address = Array.from(data.subarray(offset, offset + 4)).join('.');
      result.push(ttl ? {address, ttl: lifetime} : address);
    }
    offset += length;
  }
  if (!result.length) throw dnsError('ENODATA', hostname);
  return result;
}

export class Resolver {
  constructor(options = {}) {
    this.timeout = options.timeout > 0 ? options.timeout : 5000;
    this.tries = options.tries > 0 ? options.tries : 4;
    this.servers = systemServers();
    this.pending = new Set();
  }
  setServers(servers) {
    if (!Array.isArray(servers)) throw new TypeError('servers must be an array');
    servers.forEach(serverAddress);
    this.servers = servers.slice();
  }
  getServers() { return this.servers.slice(); }
  cancel() { for (const cancel of [...this.pending]) cancel(); }
  resolve4(hostname, options = {}) {
    if (typeof hostname !== 'string') throw new TypeError('hostname must be a string');
    const id = randomBytes(2).readUInt16BE(0), packet = queryPacket(hostname, id);
    const servers = this.servers.map(serverAddress);
    if (!servers.length) return Promise.reject(dnsError('ENOTINITIALIZED', hostname));
    return new Promise((resolve, reject) => {
      let socket, timer, finished = false, attempts = 0;
      const finish = (error, result) => {
        if (finished) return;
        finished = true; clearTimeout(timer); this.pending.delete(cancel);
        if (socket && socket.state !== 'closed') socket.close();
        if (error) reject(error); else resolve(result);
      };
      const cancel = () => finish(dnsError('ECANCELLED', hostname));
      this.pending.add(cancel);
      const attempt = () => {
        if (finished) return;
        if (socket && socket.state !== 'closed') socket.close();
        if (attempts >= this.tries * servers.length) { finish(dnsError('ETIMEOUT', hostname)); return; }
        const server = servers[attempts++ % servers.length];
        socket = createSocket(isIPv6(server.address) ? 'udp6' : 'udp4');
        socket.on('error', () => { clearTimeout(timer); attempt(); });
        socket.on('message', (message, peer) => {
          if (peer.address !== server.address || peer.port !== server.port) return;
          try { const result = readReply(message, id, hostname, options.ttl); if (result) finish(null, result); }
          catch (error) { finish(error.code ? error : dnsError('EBADRESP', hostname)); }
        });
        timer = setTimeout(attempt, this.timeout);
        socket.send(packet, server.port, server.address, error => { if (error) { clearTimeout(timer); attempt(); } });
      };
      attempt();
    });
  }
}
