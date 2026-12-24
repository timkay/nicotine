import { bytesOf } from '../../../bytes.js';
import { certificates } from './certificates.js';
import { utf8 } from '../../../nicotine/text.js';

// Secure Transport supplies synchronous TLS 1.2 on an existing socket. Apple
// deprecates this API in favor of Network.framework; see BusyBox's TLS.md.
export function wrapTLS(socket, hostname, {caFile} = {}) {
  const api = Native.library('/System/Library/Frameworks/Security.framework/Security');
  const cf = Native.library('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
  const libc = Native.library('/usr/lib/libSystem.B.dylib');
  const context = api.ptr.SSLCreateContext(null, 1, 0); // Client, stream.
  if (Native.isNull(context)) throw Error('Cannot create macOS TLS context');
  let ioError, authenticated = false, ended = false, closed = false;
  const check = (status, operation) => {
    if (status) throw ioError || Error('TLS ' + operation + ' failed (macOS ' + status + ')');
  };
  // Retain both callbacks until SSLClose and CFRelease finish. Secure Transport
  // invokes them synchronously on the calling thread, with borrowed buffers.
  const read = Native.callback.i32(null, null, null, (_, data, length) => {
    const count = new BigUint64Array(1);
    libc.ptr.memcpy(count.buffer, length, 8n);
    const requested = Number(count[0]);
    let transferred = 0;
    try {
      while (transferred < requested) {
        const bytes = socket.read(requested - transferred);
        if (!bytes.length) throw Error('TLS connection ended without close_notify');
        libc.ptr.memcpy(Native.pointer(Native.address(data) + BigInt(transferred)), bytes.buffer, BigInt(bytes.length));
        transferred += bytes.length;
      }
      return 0;
    } catch (error) { ioError = error; return -9806; } // errSSLClosedAbort
    finally { count[0] = BigInt(transferred); libc.ptr.memcpy(length, count.buffer, 8n); }
  });
  const write = Native.callback.i32(null, null, null, (_, data, length) => {
    const count = new BigUint64Array(1);
    libc.ptr.memcpy(count.buffer, length, 8n);
    try {
      const bytes = new Uint8Array(Number(count[0]));
      libc.ptr.memcpy(bytes.buffer, data, count[0]);
      socket.write(bytes);
      return 0;
    } catch (error) {
      ioError = error; count[0] = 0n; libc.ptr.memcpy(length, count.buffer, 8n);
      return -9806;
    }
  });
  function verifyPeer() {
    const output = new BigUint64Array(1);
    check(api.SSLCopyPeerTrust(context, output.buffer), 'peer certificate');
    const trust = Native.pointer(output[0]);
    const owned = [trust];
    try {
      const name = cf.ptr.CFStringCreateWithCString(null, hostname, 0x08000100);
      owned.push(name);
      const policy = api.ptr.SecPolicyCreateSSL(true, name);
      owned.push(policy);
      check(api.SecTrustSetPolicies(trust, policy), 'hostname policy');
      check(api.SecTrustSetNetworkFetchAllowed(trust, false), 'offline trust policy');
      if (caFile) {
        const anchors = certificates(caFile).map(bytes => {
          const data = cf.ptr.CFDataCreate(null, bytes.buffer, BigInt(bytes.length));
          owned.push(data);
          const certificate = api.ptr.SecCertificateCreateWithData(null, data);
          if (Native.isNull(certificate)) throw Error('Invalid CA certificate');
          owned.push(certificate);
          return Native.address(certificate);
        });
        const pointers = new BigUint64Array(anchors);
        // No callbacks: owned[] keeps certificates alive through evaluation.
        const array = cf.ptr.CFArrayCreate(null, pointers.buffer, BigInt(anchors.length), null);
        owned.push(array);
        check(api.SecTrustSetAnchorCertificates(trust, array), 'CA file');
        check(api.SecTrustSetAnchorCertificatesOnly(trust, true), 'exclusive CA file');
      }
      const errorOutput = new BigUint64Array(1);
      if (!api.u8.SecTrustEvaluateWithError(trust, errorOutput.buffer)) {
        const error = Native.pointer(errorOutput[0]);
        let detail = '';
        if (!Native.isNull(error)) {
          owned.push(error);
          const description = cf.ptr.CFErrorCopyDescription(error);
          owned.push(description);
          const buffer = new ArrayBuffer(4096);
          if (!Native.isNull(description) && cf.u8.CFStringGetCString(description, buffer, 4096n, 0x08000100))
            detail = ': ' + utf8(buffer).split('\0', 1)[0];
          else detail = ' (macOS ' + cf.i64.CFErrorGetCode(error) + ')';
        }
        throw Error('TLS certificate or hostname verification failed' + detail);
      }
    } finally { for (const value of owned.reverse()) if (!Native.isNull(value)) cf.void.CFRelease(value); }
  }
  try {
    // Darwin send() otherwise raises SIGPIPE if the peer closes while writing.
    check(libc.setsockopt(socket.handle, 0xffff, 0x1022, new Int32Array([1]).buffer, 4), 'SO_NOSIGPIPE');
    check(api.SSLSetIOFuncs(context, read, write), 'I/O setup');
    check(api.SSLSetConnection(context, null), 'connection setup');
    check(api.SSLSetProtocolVersionMin(context, 8), 'minimum TLS 1.2 version');
    check(api.SSLSetPeerDomainName(context, hostname, BigInt(bytesOf(hostname).length)), 'peer name');
    // Pausing automatic validation is paired with mandatory SecTrust evaluation
    // before the handshake continues or any HTTP data can be sent.
    check(api.SSLSetSessionOption(context, 0, true), 'server authentication pause');
    let status = api.SSLHandshake(context);
    if (status === -9841) { verifyPeer(); authenticated = true; status = api.SSLHandshake(context); }
    check(status, 'handshake');
    if (!authenticated) throw Error('TLS handshake did not authenticate the server');
    return {
      read(size = 65536) {
        if (ended) return new Uint8Array();
        const bytes = new Uint8Array(size), count = new BigUint64Array(1);
        const status = api.SSLRead(context, bytes.buffer, BigInt(size), count.buffer);
        if (status === -9805) ended = true; // Authenticated close_notify.
        else check(status, 'read');
        return bytes.subarray(0, Number(count[0]));
      },
      write(value) {
        const bytes = typeof value === 'string' ? bytesOf(value) : value;
        for (let offset = 0; offset < bytes.length;) {
          const chunk = bytes.slice(offset, offset + 16384), count = new BigUint64Array(1);
          check(api.SSLWrite(context, chunk.buffer, BigInt(chunk.length), count.buffer), 'write');
          if (!count[0]) throw Error('TLS write made no progress');
          offset += Number(count[0]);
        }
      },
      close() {
        if (closed) return;
        closed = true;
        try { api.SSLClose(context); }
        finally { cf.void.CFRelease(context); socket.close(); }
        // Reference the callbacks through the last native operation.
        void read; void write;
      },
    };
  } catch (error) { cf.void.CFRelease(context); throw error; }
}
