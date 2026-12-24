import { wide } from '../../nicotine/text.js';
import { certificates, pem } from './pem.js';
import { importIdentityKey } from './identity-windows.js';
export { createIdentity } from './identity-windows.js';
import { verifyPeer } from './win-trust.js';

const LIMIT = 1048576;
const CONTINUE = 0x90312, INCOMPLETE = 0x80090318, EXPIRED = 0x90317;
const security = Native.library('secur32.dll');
const crypto = Native.library('crypt32.dll');
const cng = Native.library('ncrypt.dll');
const libc = Native.library('msvcrt.dll');
function check(status, operation) {
  if (status) throw Error(operation + ' (0x' + (status >>> 0).toString(16) + ')');
}
function copy(address, length) {
  if (length > LIMIT) throw Error('Oversized native TLS buffer');
  const bytes = new Uint8Array(length);
  if (length) libc.ptr.memcpy(bytes.buffer, Native.pointer(address), BigInt(length));
  return bytes;
}
function concat(parts) {
  const length = parts.reduce((sum, bytes) => sum + bytes.length, 0);
  if (length > LIMIT) throw Error('TLS queue exceeds 1 MiB');
  const result = new Uint8Array(length);
  let offset = 0;
  for (const bytes of parts) { result.set(bytes, offset); offset += bytes.length; }
  return result;
}
// Win64 SecBuffer and SecBufferDesc. items retain every borrowed input buffer.
function buffers(items) {
  const storage = new ArrayBuffer(items.length * 16), fields = new DataView(storage);
  items.forEach(([type, bytes], index) => {
    fields.setUint32(index * 16, bytes?.byteLength || 0, true);
    fields.setUint32(index * 16 + 4, type, true);
    fields.setBigUint64(index * 16 + 8, bytes ? Native.address(bytes) : 0n, true);
  });
  const descriptor = new ArrayBuffer(16), header = new DataView(descriptor);
  header.setUint32(4, items.length, true);
  header.setBigUint64(8, Native.address(storage), true);
  return {items, storage, fields, descriptor};
}
function entries(list, type) {
  const result = [];
  for (let i = 0; i < list.items.length; i++) {
    if (list.fields.getUint32(i * 16 + 4, true) === type) result.push({
      length: list.fields.getUint32(i * 16, true),
      address: list.fields.getBigUint64(i * 16 + 8, true),
    });
  }
  return result;
}
function dataOf(list, type) { return concat(entries(list, type).map(item => copy(item.address, item.length))); }

export function createContext(options = {}, server = false) {
  if (nicotine.platform !== 'windows') throw Error('Windows Schannel engine only');
  for (const name of Object.keys(options)) {
    if (!['cert', 'key', 'ca', 'rejectUnauthorized', 'requestCert', 'minVersion', 'maxVersion'].includes(name))
      throw Error('Unsupported TLS option: ' + name);
  }
  for (const name of ['rejectUnauthorized', 'requestCert'])
    if (options[name] !== undefined && typeof options[name] !== 'boolean') throw Error(name + ' must be boolean');
  if (server && options.ca !== undefined) throw Error('Server CA validation requires unsupported requestCert');
  if (options.requestCert) throw Error('Client certificate requests are not supported');
  if (options.minVersion !== undefined && options.minVersion !== 'TLSv1.2') throw Error('Only TLSv1.2 supported');
  if (options.maxVersion !== undefined && options.maxVersion !== 'TLSv1.2') throw Error('Only TLSv1.2 supported');
  if (!!options.cert !== !!options.key || (server && !options.cert)) throw Error('Identity requires cert and key PEM');
  if (!server && options.cert) throw Error('Client identities are not supported');
  if (options.ca !== undefined) {
    const values = Array.isArray(options.ca) ? options.ca : [options.ca];
    if (values.length > 256 || values.reduce((sum, value) => sum + (value?.length || 0), 0) > LIMIT)
      throw Error('CA input exceeds bounded context limits');
  }
  // Validate and copy CA input now; subsequent caller mutation cannot change trust.
  const ca = options.ca === undefined ? undefined : (Array.isArray(options.ca) ? options.ca : [options.ca]).map(value => {
    certificates(value);
    return value instanceof Uint8Array ? new Uint8Array(value) : value;
  });
  if (ca && !ca.length) throw Error('Empty CA list');
  const reject = options.rejectUnauthorized !== false;
  let certificate = null, provider = 0n, key = 0n, closed = false, credentialReady = false;
  const credentials = new ArrayBuffer(16), expires = new ArrayBuffer(8), sessions = new Set();
  function cleanup() {
    if (credentialReady) { security.FreeCredentialsHandle(credentials); credentialReady = false; }
    if (certificate) { crypto.CertFreeCertificateContext(certificate); certificate = null; }
    if (key) { check(cng.NCryptDeleteKey(key, 0), 'Delete identity key'); key = 0n; }
    if (provider) { cng.NCryptFreeObject(provider); provider = 0n; }
  }
  try {
    if (options.cert) {
      const certs = certificates(options.cert);
      if (certs.length !== 1) throw Error('This engine currently requires a single leaf certificate');
      certificate = crypto.ptr.CertCreateCertificateContext(1, certs[0].buffer, certs[0].length);
      if (Native.isNull(certificate)) { certificate = null; throw Error('Invalid identity certificate'); }
      const keys = pem(options.key, 'PRIVATE KEY');
      if (keys.length !== 1) throw Error('Expected one PKCS#8 key');
      try {
        const imported = importIdentityKey(keys[0]);
        provider = imported.provider;
        key = imported.key;
        // Schannel reopens the named key through this provider information.
        const info = new ArrayBuffer(48), fields = new DataView(info);
        fields.setBigUint64(0, Native.address(imported.name), true);
        fields.setBigUint64(8, Native.address(imported.providerName), true);
        fields.setUint32(40, 0, true); // CNG provider information uses zero key spec
        if (!crypto.CertSetCertificateContextProperty(certificate, 2, 0, info)) throw Error('Attach named key');
        const acquired = new BigUint64Array(1), keySpec = new Uint32Array(1), callerFree = new Uint32Array(1);
        if (!crypto.CryptAcquireCertificatePrivateKey(certificate, 0x40004, null, acquired.buffer, keySpec.buffer, callerFree.buffer))
          throw Error('Certificate/private key mismatch or inaccessible key');
        if (callerFree[0]) cng.NCryptFreeObject(acquired[0]);
      } finally { keys[0].fill(0); }
    }
    const config = new ArrayBuffer(80), settings = new DataView(config);
    const identity = new BigUint64Array(certificate ? [Native.address(certificate)] : [0n]);
    settings.setUint32(0, 4, true);
    if (certificate) {
      settings.setUint32(4, 1, true);
      settings.setBigUint64(8, Native.address(identity.buffer), true);
    }
    settings.setUint32(56, server ? 0x400 : 0x800, true); // TLS1.2 only.
    settings.setUint32(72, 0x400018, true); // Strong crypto, manual validation, no automatic credentials.
    check(security.AcquireCredentialsHandleW(null, wide('Microsoft Unified Security Protocol Provider'),
      server ? 1 : 2, null, config, null, null, credentials, expires), 'Acquire Schannel credentials');
    credentialReady = true;
  } catch (error) { cleanup(); throw error; }

  return {
    createSession(hostname) {
      if (closed) throw Error('TLS context closed');
      if (!server && (typeof hostname !== 'string' || !hostname || hostname.length > 253 || hostname.includes('\0')))
        throw Error('Client requires a valid hostname');
      const target = server ? null : wide(hostname);
      const context = new ArrayBuffer(16), attributes = new Uint32Array(1), sizes = new Uint32Array(5);
      let hasContext = false, done = false, disposed = false, ended = false, sentShutdown = false, failed = null;
      let pending = new Uint8Array(), outgoing = new Uint8Array();
      let peer = null;
      function active() {
        if (disposed) throw Error('TLS session closed');
        if (failed) throw failed;
      }
      function extra(input) {
        const length = entries(input, 5)[0]?.length || 0;
        if (length > pending.length) throw Error('Invalid Schannel extra bytes');
        pending = pending.slice(pending.length - length);
      }
      function step(input) {
        const output = buffers([[2, null]]);
        let status;
        try {
          if (server) status = security.AcceptSecurityContext(credentials, hasContext ? context : null,
            input?.descriptor || null, 0x1811c, 0, context, output.descriptor, attributes.buffer, expires) >>> 0;
          else status = security.InitializeSecurityContextW(credentials, hasContext ? context : null, target,
            0xc11c, 0, 0, input?.descriptor || null, 0, context, output.descriptor, attributes.buffer, expires) >>> 0;
          // Even failed first calls may return a context requiring deletion.
          hasContext ||= new BigUint64Array(context).some(value => value !== 0n);
          outgoing = concat([outgoing, dataOf(output, 2)]);
          return status;
        } finally {
          for (const item of entries(output, 2)) if (item.address) security.FreeContextBuffer(Native.pointer(item.address));
        }
      }
      function savePeer() {
        const pointer = new BigUint64Array(1);
        check(security.QueryContextAttributesW(context, 0x53, pointer.buffer), 'Peer certificate');
        const cert = Native.pointer(pointer[0]);
        try {
          const fields = new DataView(copy(pointer[0], 40).buffer);
          const raw = copy(fields.getBigUint64(8, true), fields.getUint32(16, true));
          const hash = new Uint8Array(32), length = new Uint32Array([32]);
          if (!crypto.CryptHashCertificate2(wide('SHA256'), 0, null, raw.buffer, raw.length, hash.buffer, length.buffer))
            throw Error('Certificate SHA256 failed');
          peer = {raw, fingerprint256: Array.from(hash, n => n.toString(16).padStart(2, '0').toUpperCase()).join(':')};
        } finally { crypto.CertFreeCertificateContext(cert); }
      }
      const session = {
        authorized: false, authorizationError: null,
        feed(bytes) {
          active();
          if (!(bytes instanceof Uint8Array)) throw Error('feed requires Uint8Array');
          if (ended && bytes.length) throw Error('Input after close_notify');
          pending = concat([pending, bytes]);
        },
        handshake() {
          active();
          if (done) return true;
          if (outgoing.length) return false; // Caller must drain before another native flight.
          if ((server || hasContext) && !pending.length) return false;
          try {
            const input = pending.length ? buffers([[2, pending.buffer], [0, null]]) : null;
            const status = step(input);
            if (status === INCOMPLETE) return false;
            if (input) extra(input);
            if (status === CONTINUE) return false;
            check(status, 'TLS handshake');
            check(security.QueryContextAttributesW(context, 4, sizes.buffer), 'TLS record sizes');
            if (!sizes[2] || sizes[0] + sizes[1] + sizes[2] > 65536) throw Error('Invalid TLS sizes');
            if (!server) {
              savePeer();
              try { verifyPeer(crypto, security, context, hostname, ca); session.authorized = true; }
              catch (error) { session.authorizationError = error; if (reject) throw error; }
            }
            done = true;
            return true;
          } catch (error) { failed = error; throw error; }
        },
        read() {
          active();
          if (!done) throw Error('TLS handshake incomplete');
          if (ended) return new Uint8Array();
          // Empty authenticated application records do not mean EOF.
          while (pending.length) {
            const input = buffers([[1, pending.buffer], [0, null], [0, null], [0, null]]);
            const status = security.DecryptMessage(context, input.descriptor, 0, null) >>> 0;
            if (status === INCOMPLETE) return null;
            if (status !== 0 && status !== EXPIRED) { failed = Error('TLS decrypt (0x' + status.toString(16) + ')'); throw failed; }
            const data = dataOf(input, 1);
            const before = pending.length;
            extra(input);
            if (status === EXPIRED) {
              if (pending.length) { failed = Error('Trailing bytes after close_notify'); throw failed; }
              ended = true; return new Uint8Array();
            }
            if (data.length) return data;
            if (pending.length >= before) { failed = Error('TLS decrypt made no progress'); throw failed; }
          }
          return null;
        },
        write(bytes) {
          active();
          if (!done || sentShutdown || ended) throw Error('TLS session is not writable');
          if (!(bytes instanceof Uint8Array) || bytes.length > 16384) throw Error('write requires at most 16 KiB');
          if (outgoing.length) return 0;
          if (!bytes.length) return 0;
          const count = Math.min(bytes.length, sizes[2]);
          const input = buffers([[7, new ArrayBuffer(sizes[0])], [1, new Uint8Array(bytes.subarray(0, count)).buffer],
            [6, new ArrayBuffer(sizes[1])], [0, null]]);
          try {
            check(security.EncryptMessage(context, 0, input.descriptor, 0), 'TLS encrypt');
            outgoing = concat([dataOf(input, 7), dataOf(input, 1), dataOf(input, 6)]);
            return count;
          } catch (error) { failed = error; throw error; }
        },
        drain() {
          if (disposed) throw Error('TLS session closed');
          if (!outgoing.length) return null;
          // Bound each returned chunk even for multi-record handshake flights.
          const bytes = outgoing.slice(0, 18432);
          outgoing = outgoing.slice(bytes.length);
          return bytes;
        },
        shutdown() {
          active();
          if (sentShutdown) return true;
          if (!done) throw Error('TLS handshake incomplete');
          if (outgoing.length) return false;
          const token = new Uint32Array([1]);
          try {
            const control = buffers([[2, token.buffer]]);
            check(security.ApplyControlToken(context, control.descriptor), 'TLS shutdown token');
            const status = step(null);
            if (status !== 0 && status !== EXPIRED && status !== CONTINUE) check(status, 'TLS shutdown');
            sentShutdown = true;
            return true;
          } catch (error) { failed = error; throw error; }
        },
        getPeerCertificate() {
          active();
          return peer ? {raw: peer.raw.slice(), fingerprint256: peer.fingerprint256} : {raw: new Uint8Array(), fingerprint256: ''};
        },
        close() {
          if (disposed) return;
          disposed = true;
          if (hasContext) security.DeleteSecurityContext(context);
          pending.fill(0); outgoing.fill(0);
          pending = outgoing = new Uint8Array();
          sessions.delete(session);
          if (closed && !sessions.size) cleanup();
        },
      };
      sessions.add(session);
      return session;
    },
    close() {
      closed = true;
      if (!sessions.size) cleanup();
    },
  };
}

