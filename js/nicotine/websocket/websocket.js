import { utf8 } from '../text.js';
import { WebSocketCrypto } from './websocket-crypto.js';
import { binaryFrame, controlFrame, ClientFrames } from './websocket-frames.js';
import { encodeText } from '../encode-text.js';
import { OWNED_DOCUMENT_ORIGIN } from '../document-origin.js';

const ascii = text => Uint8Array.from(text, character => character.charCodeAt(0));
const text = bytes => String.fromCharCode(...bytes);
const WINDOW_BYTES = 4 * 1024 * 1024;

// The app registers each authorized endpoint before giving its private URL to a viewer.
// Requests cannot name arbitrary network destinations. This listener is local
// to the current process and binds only the IPv4 loopback interface.
export class WebSocketBridge {
  constructor(network, hooks) {
    this.hooks = hooks;
    this.documentOrigin = OWNED_DOCUMENT_ORIGIN;
    this.network = network;
    this.crypto = new WebSocketCrypto(network.libc);
    this.routes = new Map(); this.clients = new Map();
    this.listener = network.socket(1);
    try {
      const address = network.address('127.0.0.1', 1, 1);
      new DataView(address).setUint16(2, 0); // Ask the OS for an unused local port.
      if (network.api.bind(this.listener, address, 16) || network.api.listen(this.listener, 16)) throw Error('Cannot open local viewer bridge');
      const length = new Uint32Array([16]);
      if (network.api.getsockname(this.listener, address, length.buffer)) throw Error('Cannot read local viewer port');
      this.port = new DataView(address).getUint16(2);
      this.origin = `http://127.0.0.1:${this.port}`;
    } catch (error) { network.closeSocket(this.listener); throw error; }
  }
  register(endpoint) {
    this.close(endpoint.id);
    const token = this.crypto.token();
    this.routes.set(token, {...endpoint, mediaClients: {}});
    this.network.watchSockets();
    return `ws://127.0.0.1:${this.port}/${token}`;
  }
  windowChannel(socketURL, receive, failed) {
    const token = socketURL.slice(socketURL.lastIndexOf('/') + 1);
    const route = this.routes.get(token);
    if (!route) throw Error('Unknown viewer window');
    route.windowReceive = receive; route.windowFailed = failed;
    return value => {
      const client = route.window;
      if (!client || client.finishing || this.clients.get(client.socket) !== client) return false;
      const bytes = new Uint8Array(encodeText(JSON.stringify(value)));
      if (bytes.length > 20000 || client.queue.reduce((sum, item) => sum + item.data.length, 0) > 1048576)
        throw Error('Viewer window queue exceeds limit');
      const buffer = new ArrayBuffer(bytes.length + 10);
      new Uint8Array(buffer, 10).set(bytes);
      const frame = binaryFrame(buffer, bytes.length); frame[0] = 0x81;
      client.queue.push({data: frame});
      // The socket loop owns writes and reports disconnects to this viewer.
      this.network.watchSockets();
      return true;
    };
  }
  pageURL(socketURL, html) {
    const prefix = `ws://127.0.0.1:${this.port}/`;
    const token = socketURL.startsWith(prefix) && socketURL.slice(prefix.length);
    const route = token && this.routes.get(token);
    if (!route) throw Error('Unknown viewer page');
    const page = new Uint8Array(encodeText(html));
    if (page.length > 2 * 1024 * 1024) throw Error('Viewer page exceeds limit');
    route.page = page;
    return `${this.origin}/${token}/viewer`;
  }
  accept() {
    if (this.closed) return;
    const network = this.network;
    for (let count = 0; count < 8; count++) {
      const socket = (network.windows ? network.api.u64 : network.api).accept(this.listener, null, null);
      if (network.invalidSocket(socket)) {
        const error = network.error();
        if (network.pending(error)) return;
        // Signals can interrupt an accept; the listener remains usable.
        if (error === (network.windows ? 10004 : 4)) continue;
        throw Error('Cannot accept local viewer connection (OS error ' + error + ')');
      }
      if (this.clients.size >= 64) { network.closeSocket(socket); continue; }
      network.configureSocket(socket, 1);
      const client = {socket, queue: [], header: '', deadline: Date.now() + 10000, sent: 0, acknowledged: 0};
      client.frames = new ClientFrames((opcode, bytes) => this.message(client, opcode, bytes), (opcode, bytes) => {
        if (opcode === 9) client.queue.push({data: controlFrame(10, bytes)});
        if (opcode === 8) this.finish(client, 'Remote viewer disconnected', bytes);
      });
      this.clients.set(socket, client);
    }
  }
  handshake(client, bytes) {
    client.header += text(bytes);
    const end = client.header.indexOf('\r\n\r\n');
    if (end < 0) { if (client.header.length > 8192) throw Error('Local viewer request exceeds limit'); return; }
    if (end > 8192) throw Error('Local viewer request exceeds limit');
    const lines = client.header.slice(0, end).split('\r\n');
    const request = /^GET \/([a-f0-9]{64})(\/viewer|\/video|\/audio|\/window)? HTTP\/1\.1$/.exec(lines.shift());
    const route = request && this.routes.get(request[1]);
    if (!route) throw Error('Unknown local viewer connection');
    const headers = new Map();
    for (const line of lines) {
      const colon = line.indexOf(':');
      if (colon <= 0) throw Error('Invalid local viewer header');
      const key = line.slice(0, colon).toLowerCase(), value = line.slice(colon + 1).trim();
      if (headers.has(key)) throw Error('Duplicate local viewer header');
      headers.set(key, value);
    }
    if (headers.get('host') !== `127.0.0.1:${this.port}`) throw Error('Invalid local viewer host');
    if (request[2] === '/viewer') {
      if (!route.page || headers.has('upgrade')) throw Error('Unknown local viewer page');
      const response = 'HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\n' +
        `Content-Length: ${route.page.length}\r\nConnection: close\r\nCache-Control: no-store\r\n` +
        'Referrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\n' +
        `Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src ws://127.0.0.1:${this.port}; img-src data:; media-src blob:; worker-src blob:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'\r\n\r\n`;
      client.queue.push({data: ascii(response)}, {data: route.page});
      // An HTTP page request never owns or closes the corresponding upstream stream.
      client.pageRoute = route; client.header = ''; client.finishing = true;
      client.deadline = Date.now() + 10000;
      return;
    }
    const mediaKind = request[2]?.slice(1);
    if (mediaKind ? (mediaKind === 'window' ? route.window : route.mediaClients[mediaKind]) : route.client) throw Error('Local viewer is already connected');
    const key = headers.get('sec-websocket-key');
    if (![this.origin, 'null', this.documentOrigin].includes(headers.get('origin')) ||
        headers.get('upgrade')?.toLowerCase() !== 'websocket' ||
        !headers.get('connection')?.toLowerCase().split(/\s*,\s*/).includes('upgrade') ||
        headers.get('sec-websocket-version') !== '13' || !/^[A-Za-z0-9+/]{22}==$/.test(key || '')) throw Error('Invalid local viewer handshake');
    const response = 'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + this.crypto.accept(key) + '\r\n\r\n';
    if (mediaKind === 'window') {
      if (!route.windowReceive || headers.get('origin') !== this.origin) throw Error('Unknown viewer window channel');
      client.windowRoute = route; route.window = client;
      client.queue.push({data: ascii(response)});
      const remaining = ascii(client.header.slice(end + 4)); client.header = '';
      if (remaining.length) client.frames.feed(remaining);
      return;
    }
    if (mediaKind) {
      client.media = this.hooks.media(route, mediaKind);
      client.mediaKind = mediaKind; client.mediaRoute = route; route.mediaClients[mediaKind] = client;
      client.queue.push({data: ascii(response)});
      const remaining = ascii(client.header.slice(end + 4)); client.header = '';
      if (remaining.length) client.frames.feed(remaining);
      return;
    }
    client.queue.push({data: ascii(response)});
    client.route = route; route.client = client;
    const remaining = ascii(client.header.slice(end + 4)); client.header = '';
    this.hooks.open(route, {
      connected: () => this.hooks.event?.(route, {event: 'tcp-connected'}),
      writable: () => this.clients.get(client.socket) === client && !client.finishing && client.sent - client.acknowledged < WINDOW_BYTES,
      receive: (buffer, length) => {
        if (this.clients.get(client.socket) !== client || client.finishing) return;
        client.sent += length;
        client.queue.push({data: binaryFrame(buffer, length)});
        this.network.flush(client, Date.now() + 2);
      },
      error: detail => this.finish(client, detail),
    });
    this.hooks.event?.(route, {event: 'transport', transport: 'binary-websocket'});
    if (remaining.length) client.frames.feed(remaining);
  }
  message(client, opcode, bytes) {
    if (client.finishing) return;
    if (client.windowRoute) {
      if (opcode !== 1 || bytes.length > 20000) throw Error('Invalid viewer window message');
      client.windowRoute.windowReceive(utf8(bytes));
      return;
    }
    if (opcode === 1) {
      // Browser acknowledgements bound data waiting for decoding. They are
      // local flow control and never enter the upstream byte stream.
      if (!bytes.length || bytes.length > 16 || bytes.some(byte => byte < 48 || byte > 57)) throw Error('Invalid viewer acknowledgement');
      const count = Number(text(bytes));
      if (!Number.isSafeInteger(count) || count < client.acknowledged || count > client.sent) throw Error('Invalid viewer acknowledgement');
      client.acknowledged = count;
      return;
    }
    if (client.media) client.media.send(bytes);
    else this.hooks.write(client.route, bytes);
  }
  finish(client, detail, closePayload) {
    if (client.finishing) return;
    client.finishing = true; client.deadline = Date.now() + 2000;
    client.media?.close();
    if (client.windowRoute) client.windowRoute.windowFailed(detail);
    if (client.mediaRoute && !closePayload) this.hooks.event?.(client.mediaRoute,
      {event: 'media-socket-error', reason: client.mediaKind + ': ' + detail});
    client.queue.push({data: controlFrame(8, closePayload || new Uint8Array([3, 233]))}); // 1001, going away
    if (client.route) {
      this.hooks.event?.(client.route, {event: closePayload ? 'viewer-closed' : 'transport-error', reason: detail});
      this.hooks.close(client.route);
      // An orderly browser close is not an upstream failure. Let the app
      // decide how to handle unexpected transport failures.
      if (!closePayload) this.hooks.failed?.(client.route, detail);
    }
  }
  poll(deadline, readySocket) {
    if (this.closed) return;
    if (readySocket === undefined || readySocket === this.listener) this.accept();
    // Applications may prioritize latency-sensitive channels. Their sockets
    // are nonblocking, so check them even when another socket caused the wake.
    // Keep the existing shared deadline and per-client batch limits.
    const clients = [...this.clients.values()].map(client => ({client,
      priority: this.hooks?.priority?.(client) === true}));
    clients.sort((a, b) => Number(b.priority) - Number(a.priority));
    for (const {client, priority} of clients) {
      // An earlier callback can close another channel in this snapshot.
      if (this.clients.get(client.socket) !== client) continue;
      const selectedSocket = priority ? undefined : readySocket;
      if (selectedSocket !== undefined && client.socket !== selectedSocket && client.media?.socket !== selectedSocket) continue;
      if (Date.now() >= deadline) break;
      try {
        if ((!client.route && !client.media && !client.windowRoute || client.finishing) && Date.now() > client.deadline) throw Error('Local viewer connection timed out');
        this.network.flush(client, deadline);
        if (client.finishing) { if (!client.queue.length) this.drop(client); continue; }
        for (let count = 0; (selectedSocket === undefined || selectedSocket === client.socket) && count < 16 && Date.now() < deadline; count++) {
          // Framing copies/owns partial messages before feed returns; the
          // socket's scratch buffer can be reused on the next read.
          const buffer = client.receiveBuffer ??= new ArrayBuffer(16384);
          const received = this.network.receive(client.socket, buffer, 16384);
          if (received < 0) break;
          if (!received) throw Error('Remote viewer disconnected');
          const bytes = new Uint8Array(buffer, 0, received);
          if (client.route || client.media || client.windowRoute) client.frames.feed(bytes); else this.handshake(client, bytes);
          if (client.finishing || this.clients.get(client.socket) !== client) break;
        }
        if (this.clients.get(client.socket) !== client) continue;
        this.network.flush(client, deadline);
        if (client.media && !client.finishing && (selectedSocket === undefined || selectedSocket === client.media.socket)) {
          // Keep at most one receive batch. Completed writes return ownership;
          // partial writes retain their packet buffers until fully sent.
          const reads = client.media.messagesPerPoll ?? 64;
          client.mediaBuffers ??= [];
          client.releaseMediaBuffer ??= buffer => {
            if (client.mediaBuffers.length < reads) client.mediaBuffers.push(buffer);
          };
          for (let count = 0; count < reads && Date.now() < deadline; count++) {
            // Leave datagrams in the OS receive buffer until the browser has
            // returned credit. Consuming and discarding them corrupts video.
            if (client.sent - client.acknowledged >= 1048576) break;
            // Keep an unused buffer after EAGAIN.
            // A queued frame takes ownership; never reuse its backing memory.
            const buffer = client.mediaBuffer ??= client.mediaBuffers.pop() || new ArrayBuffer(10 + (client.media.messageCapacity ?? 65536));
            const length = client.media.receive(buffer, deadline);
            if (length < 0) break;
            if (!length) continue;
            client.sent += length;
            client.queue.push({data: binaryFrame(buffer, length), release:client.releaseMediaBuffer});
            client.mediaBuffer = null;
          }
          this.network.flush(client, deadline);
        }
      } catch (error) { this.finish(client, error.message); this.drop(client); }
    }
  }
  watch() {
    if (this.closed) return;
    const events = this.network.events;
    events.watch(this.listener, true, false);
    for (const client of this.clients.values()) {
      events.watch(client.socket, !client.finishing, !!client.queue.length);
      if (client.media && !client.finishing)
        events.watch(client.media.socket, client.sent - client.acknowledged < 1048576, false);
    }
  }
  drop(client) {
    if (this.clients.get(client.socket) !== client) return;
    this.clients.delete(client.socket);
    // Revoke callback/send ownership before closing resources: hooks can
    // synchronously dispose a viewer or register a replacement channel.
    client.finishing = true;
    if (client.mediaRoute?.mediaClients[client.mediaKind] === client) client.mediaRoute.mediaClients[client.mediaKind] = null;
    if (client.windowRoute?.window === client) client.windowRoute.window = null;
    if (client.route?.client === client) client.route.client = null;
    this.network.closeSocket(client.socket);
    client.media?.close();
    if (client.route) this.hooks.close(client.route);
  }
  close(id) {
    for (const [token, route] of this.routes) if (route.id === id) {
      this.routes.delete(token);
      if (route.client && this.clients.has(route.client.socket)) this.drop(route.client);
      for (const client of Object.values(route.mediaClients)) if (client) this.drop(client);
      if (route.window) this.drop(route.window);
      for (const client of this.clients.values()) if (client.pageRoute === route) this.drop(client);
    }
  }
  shutdown() {
    if (this.closed) return;
    this.closed = true;
    for (const client of this.clients.values()) this.drop(client);
    this.routes.clear(); this.network.closeSocket(this.listener);
  }
}
