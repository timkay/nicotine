import { bytesOf } from '../../../bytes.js';

export function openssl(api, method, socket, hostname, {caFile} = {}) {
  // OpenSSL's socket BIO uses write(), unlike our MSG_NOSIGNAL TCP transport.
  // A closed peer must become a reported I/O error, not kill this console app.
  Native.library('libc.so.6').ptr.signal(13, 1n); // SIGPIPE, SIG_IGN
  const context = api.ptr.SSL_CTX_new(method);
  if (Native.isNull(context)) throw Error('Cannot create OpenSSL context');
  let session = null;
  const requireSuccess = (result, operation) => {
    if (result !== 1) throw Error('TLS ' + operation + ' failed');
  };
  const failed = (operation, result) => {
    const code = api.SSL_get_error(session, result);
    return Error('TLS ' + operation + ' failed (OpenSSL ' + code +
      ', certificate status ' + api.i64.SSL_get_verify_result(session) + ')');
  };
  try {
    api.void.SSL_CTX_set_verify(context, 1, null); // SSL_VERIFY_PEER; default verifier.
    requireSuccess(Number(api.i64.SSL_CTX_ctrl(context, 123, 0x303n, null)), 'minimum version'); // TLS 1.2
    requireSuccess(caFile ? api.SSL_CTX_load_verify_locations(context, caFile, null)
      : api.SSL_CTX_set_default_verify_paths(context), 'trust store');
    session = api.ptr.SSL_new(context);
    if (Native.isNull(session)) throw Error('Cannot create TLS connection');
    requireSuccess(api.SSL_set_fd(session, socket.handle), 'socket setup');
    const parameters = api.ptr.SSL_get0_param(session);
    const numeric = hostname.includes(':') || /^[\d.]+$/.test(hostname);
    requireSuccess(numeric ? api.X509_VERIFY_PARAM_set1_ip_asc(parameters, hostname)
      : api.X509_VERIFY_PARAM_set1_host(parameters, hostname, 0n), 'hostname setup');
    if (!numeric) requireSuccess(Number(api.i64.SSL_ctrl(session, 55, 0n, hostname)), 'SNI setup');
    const result = api.SSL_connect(session);
    if (result !== 1) throw failed('handshake', result);
    let closed = false;
    return {
      read(size = 65536) {
        const bytes = new Uint8Array(size);
        const count = api.SSL_read(session, bytes.buffer, size);
        if (count > 0) return bytes.subarray(0, count);
        if (api.SSL_get_error(session, count) === 6) return new Uint8Array(); // close_notify
        throw failed('read', count); // Includes unauthenticated/truncated EOF.
      },
      write(value) {
        const bytes = typeof value === 'string' ? bytesOf(value) : value;
        for (let offset = 0; offset < bytes.length;) {
          const chunk = bytes.slice(offset, offset + 16384);
          const count = api.SSL_write(session, chunk.buffer, chunk.length);
          if (count <= 0) throw failed('write', count);
          offset += count;
        }
      },
      close() {
        if (closed) return;
        closed = true;
        try { api.SSL_shutdown(session); }
        finally { api.void.SSL_free(session); api.void.SSL_CTX_free(context); socket.close(); }
      },
    };
  } catch (error) {
    if (!Native.isNull(session)) api.void.SSL_free(session);
    api.void.SSL_CTX_free(context);
    throw error;
  }
}
