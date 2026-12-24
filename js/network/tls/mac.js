// SecureTransport TLS 1.2 memory engine. No sockets, files, or keychain writes.
import {security as api, cf, system, nil, check, release, pointer, data, copyData,
  string, array, parsePEM, certificate, importKey} from './apple.js';
export {createIdentity} from './apple.js';
const CAPACITY = 262144, RECORD = 16384, WOULD_BLOCK = -9803;
class Queue {
  constructor() { this.bytes = new Uint8Array(CAPACITY); this.start = 0; this.end = 0; }
  get length() { return this.end - this.start; }
  append(bytes) {
    if (bytes.length > CAPACITY - this.length) throw Error('TLS input backpressure');
    if (this.end + bytes.length > CAPACITY) {
      this.bytes.copyWithin(0, this.start, this.end); this.end = this.length; this.start = 0;
    }
    this.bytes.set(bytes, this.end); this.end += bytes.length;
  }
  take(size) {
    const result = this.bytes.slice(this.start, this.start + size);
    this.bytes.fill(0, this.start, this.start + size); this.start += size;
    if (this.start === this.end) this.start = this.end = 0;
    return result;
  }
  clear() { this.bytes.fill(0); this.bytes = new Uint8Array(); this.start = this.end = 0; }
}
function certificates(value) { return parsePEM(value, 'CERTIFICATE').map(block => block.bytes); }
export function createContext(options = {}, server = false) {
  for (const name of Object.keys(options))
    if (!['cert', 'key', 'ca', 'rejectUnauthorized', 'requestCert'].includes(name)) throw Error('Unsupported TLS option: ' + name);
  for (const name of ['rejectUnauthorized', 'requestCert'])
    if (options[name] !== undefined && typeof options[name] !== 'boolean') throw Error(name + ' must be boolean');
  if (!server && options.requestCert !== undefined) throw Error('requestCert is server-only');
  if (!!options.cert !== !!options.key || (server && !options.cert)) throw Error('cert and key are required together');
  const requestCert = server && options.requestCert === true, reject = options.rejectUnauthorized !== false;
  if (requestCert && !reject) throw Error('Optional unverified client certificates are unsupported');
  const owned = [];
  let identityChain = null, anchors = null, closed = false;
  const own = value => { owned.push(value); return value; };
  try {
    if (options.ca !== undefined) {
      const inputs = Array.isArray(options.ca) ? options.ca : [options.ca];
      let total = 0;
      const certs = [];
      for (const input of inputs) {
        total += input.length;
        if (total > 1048576) throw Error('CA input exceeds 1 MiB');
        for (const bytes of certificates(input)) certs.push(own(certificate(bytes)));
      }
      if (!certs.length) throw Error('ca must not be empty');
      anchors = own(array(certs));
    }
    if (options.cert) {
      const certs = certificates(options.cert).map(bytes => own(certificate(bytes)));
      const key = own(importKey(options.key));
      // Public since macOS 10.12. Both objects and the identity stay in memory.
      const identity = own(pointer(api.ptr.SecIdentityCreate(null, certs[0], key), 'certificate/key identity'));
      identityChain = own(array([identity, ...certs.slice(1)]));
    }
    return {
      createSession(hostname) {
        if (closed) throw Error('TLS context is closed');
        if (!server && (typeof hostname !== 'string' || !hostname || hostname.length > 253 || /[^\x21-\x7e]/.test(hostname)))
          throw Error('Client requires an ASCII hostname or IP address');
        // Each session retains its own copy of every native dependency. Closing
        // the context prevents new sessions but does not invalidate existing ones.
        const retained = owned.map(value => cf.ptr.CFRetain(value));
        try { return session({server, requestCert, reject, hostname, anchors, identityChain}, retained); }
        catch (error) { for (const value of retained.reverse()) release(value); throw error; }
      },
      close() {
        if (closed) return;
        closed = true;
        for (const value of owned.reverse()) release(value);
      },
    };
  } catch (error) { for (const value of owned.reverse()) release(value); throw error; }
}
function session(settings, retained) {
  const {server, requestCert, reject, hostname, anchors, identityChain} = settings;
  const context = pointer(api.ptr.SSLCreateContext(null, server ? 0 : 1, 0), 'session allocation');
  const input = new Queue(), output = new Queue();
  let freed = false, complete = false, ended = false, shutting = false, localClosed = false;
  let authorized = false, authorizationError = null, verified = false, failure = null, callbackError = null;
  function live() { if (freed) throw Error('TLS session is closed'); if (failure) throw failure; }
  function status(code, operation) {
    if (callbackError) { failure = callbackError; throw failure; }
    if (!code) return true;
    if (code === WOULD_BLOCK) return false;
    failure = Error('TLS ' + operation + ' failed (macOS ' + code + ')');
    if (!complete && (!server || requestCert)) authorizationError ||= failure;
    throw failure;
  }
  // SecureTransport invokes callbacks synchronously. Buffers are borrowed only
  // through the callback return; queue copies are owned by this session.
  const readCallback = Native.callback.i32(null, null, null, (_, target, length) => {
    const count = new BigUint64Array(1);
    system.void.memcpy(count.buffer, length, 8n);
    const requested = Number(count[0]), size = Math.min(requested, input.length);
    try {
      if (size) system.void.memcpy(target, input.take(size).buffer, BigInt(size));
      count[0] = BigInt(size); system.void.memcpy(length, count.buffer, 8n);
      return size === requested ? 0 : WOULD_BLOCK;
    } catch (error) { callbackError = error; return -9806; }
  });
  const writeCallback = Native.callback.i32(null, null, null, (_, source, length) => {
    const count = new BigUint64Array(1);
    system.void.memcpy(count.buffer, length, 8n);
    const requested = Number(count[0]), size = Math.min(requested, CAPACITY - output.length);
    try {
      const bytes = new Uint8Array(size);
      if (size) { system.void.memcpy(bytes.buffer, source, BigInt(size)); output.append(bytes); }
      count[0] = BigInt(size); system.void.memcpy(length, count.buffer, 8n);
      return size === requested ? 0 : WOULD_BLOCK;
    } catch (error) { callbackError = error; return -9806; }
  });
  function peerTrust() {
    const slot = new BigUint64Array(1);
    check(api.SSLCopyPeerTrust(context, slot.buffer), 'peer trust');
    return pointer(Native.pointer(slot[0]), 'peer trust');
  }
  function verifyPeer() {
    const trust = peerTrust(), owned = [trust];
    try {
      const name = server ? null : string(hostname);
      if (name) owned.push(name);
      const policy = pointer(api.ptr.SecPolicyCreateSSL(!server, name), 'SSL policy');
      owned.push(policy);
      check(api.SecTrustSetPolicies(trust, policy), 'peer policy');
      check(api.SecTrustSetNetworkFetchAllowed(trust, false), 'offline trust');
      if (anchors) {
        check(api.SecTrustSetAnchorCertificates(trust, anchors), 'CA anchors');
        check(api.SecTrustSetAnchorCertificatesOnly(trust, true), 'exclusive CA anchors');
      }
      const error = new BigUint64Array(1);
      authorized = !!api.u8.SecTrustEvaluateWithError(trust, error.buffer);
      if (error[0]) owned.push(Native.pointer(error[0]));
      verified = true;
      if (!authorized) {
        authorizationError = Error('TLS peer certificate or hostname verification failed');
        if (reject) { failure = authorizationError; throw failure; }
      }
    } finally { for (const value of owned.reverse()) release(value); }
  }
  try {
    check(api.SSLSetIOFuncs(context, readCallback, writeCallback), 'memory callbacks');
    check(api.SSLSetConnection(context, null), 'memory connection');
    check(api.SSLSetProtocolVersionMin(context, 8), 'TLS 1.2 minimum');
    check(api.SSLSetSessionOption(context, 8, false), 'disable renegotiation');
    check(api.SSLSetSessionOption(context, 9, false), 'disable tickets');
    if (identityChain) check(api.SSLSetCertificate(context, identityChain), 'identity');
    if (!server) {
      check(api.SSLSetPeerDomainName(context, hostname, BigInt(hostname.length)), 'SNI');
      check(api.SSLSetSessionOption(context, 0, true), 'server auth pause');
    } else if (requestCert) {
      check(api.SSLSetClientSideAuthenticate(context, 1), 'require client certificate');
      check(api.SSLSetSessionOption(context, 2, true), 'client auth pause');
    }
    return {
      get authorized() { return authorized; },
      get authorizationError() { return authorizationError; },
      feed(bytes) {
        live();
        if (!(bytes instanceof Uint8Array)) throw Error('feed requires Uint8Array');
        input.append(bytes);
      },
      handshake() {
        live(); if (complete) return true;
        try {
          let code = api.SSLHandshake(context);
          if (code === -9841) { verifyPeer(); code = api.SSLHandshake(context); }
          if (!status(code, 'handshake')) return false;
          // A resumed/anonymous handshake must never bypass the policy.
          if ((!server || requestCert) && !verified) verifyPeer();
          complete = true;
          return true;
        } catch (error) {
          failure = error;
          if (!server || requestCert) authorizationError ||= error;
          throw error;
        }
      },
      read() {
        live(); if (!complete) throw Error('TLS handshake incomplete');
        if (ended) return new Uint8Array();
        const bytes = new Uint8Array(RECORD), count = new BigUint64Array(1);
        const code = api.SSLRead(context, bytes.buffer, BigInt(RECORD), count.buffer);
        if (code === -9805) ended = true;
        else status(code, 'read');
        return count[0] ? bytes.slice(0, Number(count[0])) : ended ? new Uint8Array() : null;
      },
      write(bytes) {
        live(); if (!complete || shutting || ended) throw Error('TLS session cannot write');
        if (!(bytes instanceof Uint8Array) || bytes.length > RECORD) throw Error('write requires Uint8Array of at most 16 KiB');
        if (!bytes.length || output.length > CAPACITY - 32768) return 0;
        const copy = new Uint8Array(bytes), count = new BigUint64Array(1);
        try {
          status(api.SSLWrite(context, copy.buffer, BigInt(copy.length), count.buffer), 'write');
          return Number(count[0]);
        } finally { copy.fill(0); }
      },
      drain() {
        if (freed) throw Error('TLS session is closed');
        return output.length ? output.take(Math.min(18432, output.length)) : null;
      },
      shutdown() {
        live(); if (!complete) throw Error('TLS handshake incomplete');
        shutting = true;
        if (localClosed) return true;
        if (output.length > CAPACITY - 32768) return false;
        localClosed = status(api.SSLClose(context), 'close_notify');
        // True means local close_notify queued, regardless of peer response.
        return localClosed;
      },
      getPeerCertificate() {
        live(); if (!complete) throw Error('TLS handshake incomplete');
        const trust = peerTrust();
        let storage = null;
        try {
          const peer = pointer(api.ptr.SecTrustGetCertificateAtIndex(trust, 0n), 'peer certificate');
          storage = pointer(api.ptr.SecCertificateCopyData(peer), 'peer DER');
          const raw = copyData(storage), digest = new Uint8Array(32);
          system.ptr.CC_SHA256(raw.buffer, raw.length, digest.buffer);
          return {raw, fingerprint256: [...digest].map(byte => byte.toString(16).padStart(2, '0').toUpperCase()).join(':')};
        } finally { release(storage); release(trust); }
      },
      close() {
        if (freed) return;
        freed = true;
        // No SSLClose here: close() frees without emitting protocol traffic.
        release(context);
        for (const value of retained.reverse()) release(value);
        input.clear(); output.clear();
        void readCallback; void writeCallback;
      },
    };
  } catch (error) { release(context); throw error; }
}
