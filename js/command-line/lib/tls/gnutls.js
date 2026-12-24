import { bytesOf } from '../../../bytes.js';

export function gnutls(api, socket, hostname, {caFile} = {}) {
  const libc = Native.library('libc.so.6');
  const output = new BigUint64Array(1);
  const check = result => {
    if (result < 0) throw Error('TLS: ' + api.str.gnutls_strerror(Number(result)));
    return result;
  };
  const transfer = operation => {
    const deadline = performance.now() + 10000;
    for (;;) {
      const result = operation();
      // Even a blocking connection can yield while processing TLS 1.3 tickets.
      if (result != -28 && result != -52) return check(result); // AGAIN / INTERRUPTED
      if (performance.now() >= deadline) throw Error('TLS operation timed out');
      libc.usleep(1000);
    }
  };
  check(api.gnutls_certificate_allocate_credentials(output.buffer));
  const credentials = Native.pointer(output[0]);
  let session = null;
  try {
    const count = check(caFile ? api.gnutls_certificate_set_x509_trust_file(credentials, caFile, 1)
      : api.gnutls_certificate_set_x509_system_trust(credentials));
    if (!count) throw Error('TLS trust store contains no CA certificates');
    check(api.gnutls_init(output.buffer, 2 | 64)); // GNUTLS_CLIENT | GNUTLS_NO_SIGNAL
    session = Native.pointer(output[0]);
    check(api.gnutls_priority_set_direct(session, 'NORMAL:-VERS-ALL:+VERS-TLS1.3:+VERS-TLS1.2', null));
    check(api.gnutls_credentials_set(session, 1, credentials)); // GNUTLS_CRD_CERTIFICATE
    if (!hostname.includes(':') && !/^[\d.]+$/.test(hostname))
      check(api.gnutls_server_name_set(session, 1, hostname, BigInt(bytesOf(hostname).length)));
    api.void.gnutls_session_set_verify_cert(session, hostname, 0);
    api.void.gnutls_transport_set_int2(session, socket.handle, socket.handle);
    transfer(() => api.gnutls_handshake(session));
    let closed = false;
    return {
      read(size = 65536) {
        const bytes = new Uint8Array(size);
        const count = Number(transfer(() => api.i64.gnutls_record_recv(session, bytes.buffer, BigInt(size))));
        return bytes.subarray(0, count); // Premature EOF is a negative result, not success.
      },
      write(value) {
        const bytes = typeof value === 'string' ? bytesOf(value) : value;
        for (let offset = 0; offset < bytes.length;) {
          const chunk = bytes.slice(offset, offset + 16384);
          const count = Number(transfer(() => api.i64.gnutls_record_send(session, chunk.buffer, BigInt(chunk.length))));
          if (!count) throw Error('TLS write made no progress');
          offset += count;
        }
      },
      close() {
        if (closed) return;
        closed = true;
        try { api.gnutls_bye(session, 1); } // GNUTLS_SHUT_WR; do not wait for peer.
        finally { api.void.gnutls_deinit(session); api.void.gnutls_certificate_free_credentials(credentials); socket.close(); }
      },
    };
  } catch (error) {
    if (!Native.isNull(session)) api.void.gnutls_deinit(session);
    api.void.gnutls_certificate_free_credentials(credentials);
    throw error;
  }
}
