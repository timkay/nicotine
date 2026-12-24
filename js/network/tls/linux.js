import { asBytes } from '../../node/data.js';
export { createIdentity } from './identity-linux.js';

// Memory BIOs keep every TLS operation nonblocking and independent of a socket
// or GUI loop. OpenSSL owns all bulk cryptography and certificate validation.
export function createContext(options = {}, server = false) {
  const ssl = Native.library('libssl.so.3');
  const crypto = Native.library('libcrypto.so.3');
  const context = ssl.ptr.SSL_CTX_new(ssl.ptr.TLS_method());
  if (Native.isNull(context)) throw Error('Cannot create TLS context');
  let closed = false;
  const checked = (value, operation) => { if (value !== 1) throw Error('TLS ' + operation + ' failed'); };
  function pem(value, read, use, free) {
    const bytes = asBytes(value);
    const storage = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const bio = crypto.ptr.BIO_new_mem_buf(storage, bytes.length);
    if (Native.isNull(bio)) throw Error('Cannot allocate PEM input');
    let item = null;
    try {
      item = read(bio, null, undefined, null);
      if (Native.isNull(item)) throw Error('Invalid TLS PEM data (OpenSSL ' + crypto.str.ERR_error_string(crypto.u64.ERR_get_error(), null) + ')');
      use(item);
    } finally {
      if (!Native.isNull(item)) free(item);
      crypto.BIO_free(bio);
      void storage; // Memory BIO borrows this buffer through the last native read.
    }
  }
  try {
    checked(Number(ssl.i64.SSL_CTX_ctrl(context, 123, 0x303n, null)), 'minimum version');
    const verify = server ? (options.requestCert ? (options.rejectUnauthorized === false ? 1 : 3) : 0)
      : options.rejectUnauthorized === false ? 0 : 1;
    ssl.void.SSL_CTX_set_verify(context, verify, null);
    if (options.ca) {
      const store = ssl.ptr.SSL_CTX_get_cert_store(context);
      for (const value of Array.isArray(options.ca) ? options.ca : [options.ca]) {
        const text = typeof value === 'string' ? value : String.fromCharCode(...asBytes(value));
        const chain = text.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g);
        if (!chain?.length) throw Error('TLS ca contains no PEM certificate');
        for (const cert of chain) pem(cert, crypto.ptr.PEM_read_bio_X509,
          item => checked(crypto.X509_STORE_add_cert(store, item), 'CA certificate'), crypto.void.X509_free);
      }
    } else checked(options.caFile ? ssl.SSL_CTX_load_verify_locations(context, options.caFile, null)
      : ssl.SSL_CTX_set_default_verify_paths(context), 'trust store');
    if (options.cert || options.key || server) {
      if (!options.cert || !options.key) throw Error('TLS identity requires both cert and key');
      const text = typeof options.cert === 'string' ? options.cert : String.fromCharCode(...asBytes(options.cert));
      const chain = text.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g);
      if (!chain?.length) throw Error('TLS identity contains no certificate');
      pem(chain[0], crypto.ptr.PEM_read_bio_X509, item => checked(ssl.SSL_CTX_use_certificate(context, item), 'certificate'), crypto.void.X509_free);
      for (const cert of chain.slice(1)) pem(cert, crypto.ptr.PEM_read_bio_X509,
        item => checked(Number(ssl.i64.SSL_CTX_ctrl(context, 89, 1n, item)), 'certificate chain'), crypto.void.X509_free);
      pem(options.key, crypto.ptr.PEM_read_bio_PrivateKey,
        item => checked(ssl.SSL_CTX_use_PrivateKey(context, item), 'private key'), crypto.void.EVP_PKEY_free);
      checked(ssl.SSL_CTX_check_private_key(context), 'key/certificate match');
    }
  } catch (error) { ssl.void.SSL_CTX_free(context); throw error; }

  return {
    close() { if (!closed) { closed = true; ssl.void.SSL_CTX_free(context); } },
    createSession(hostname) {
      if (closed) throw Error('TLS context is closed');
      const session = ssl.ptr.SSL_new(context);
      if (Native.isNull(session)) throw Error('Cannot allocate TLS session');
      const input = crypto.ptr.BIO_new(crypto.ptr.BIO_s_mem());
      const output = crypto.ptr.BIO_new(crypto.ptr.BIO_s_mem());
      if (Native.isNull(input) || Native.isNull(output)) {
        if (!Native.isNull(input)) crypto.BIO_free(input);
        if (!Native.isNull(output)) crypto.BIO_free(output);
        ssl.void.SSL_free(session); throw Error('Cannot allocate TLS buffers');
      }
      ssl.void.SSL_set_bio(session, input, output); // Ownership passes to SSL.
      let disposed = false, complete = false, ended = false;
      function failed(result, operation) {
        const code = ssl.SSL_get_error(session, result);
        if (code === 2 || code === 3) return false; // WANT_READ / WANT_WRITE
        if (code === 6) { ended = true; return false; }
        throw Error('TLS ' + operation + ' failed (OpenSSL ' + code + ', verification ' + ssl.i64.SSL_get_verify_result(session) + ')');
      }
      function pending(bio) { return Number(crypto.i64.BIO_ctrl(bio, 10, 0n, null)); }
      try {
        if (server) ssl.void.SSL_set_accept_state(session);
        else {
          if (!hostname) throw Error('TLS client requires a hostname');
          ssl.void.SSL_set_connect_state(session);
          const parameters = ssl.ptr.SSL_get0_param(session);
          const numeric = hostname.includes(':') || /^[\d.]+$/.test(hostname);
          checked(numeric ? crypto.X509_VERIFY_PARAM_set1_ip_asc(parameters, hostname)
            : crypto.X509_VERIFY_PARAM_set1_host(parameters, hostname, 0n), 'hostname');
          if (!numeric) checked(Number(ssl.i64.SSL_ctrl(session, 55, 0n, hostname)), 'server name');
        }
      } catch (error) { ssl.void.SSL_free(session); throw error; }
      const result = {
        authorized: false, authorizationError: null,
        feed(bytes) {
          if (pending(input) + bytes.length > 1048576) throw Error('TLS input exceeds 1 MiB');
          const data = new Uint8Array(bytes);
          if (crypto.BIO_write(input, data.buffer, data.length) !== data.length) throw Error('Cannot buffer TLS input');
        },
        handshake() {
          if (complete) return true;
          crypto.void.ERR_clear_error();
          const status = ssl.SSL_do_handshake(session);
          if (status !== 1) { failed(status, 'handshake'); return false; }
          complete = true;
          const peer = ssl.ptr.SSL_get1_peer_certificate(session);
          const verified = !Native.isNull(peer) && ssl.i64.SSL_get_verify_result(session) === 0n;
          if (!Native.isNull(peer)) crypto.void.X509_free(peer);
          result.authorized = verified;
          if (!verified && (!server || options.requestCert)) result.authorizationError = Error('TLS peer certificate is not trusted');
          return true;
        },
        read() {
          if (ended) return new Uint8Array();
          const bytes = new Uint8Array(16384);
          crypto.void.ERR_clear_error();
          const count = ssl.SSL_read(session, bytes.buffer, bytes.length);
          if (count > 0) return bytes.subarray(0, count);
          failed(count, 'read');
          return ended ? new Uint8Array() : null;
        },
        write(bytes) {
          if (!complete || ended) throw Error('TLS session is not writable');
          if (pending(output) > 1048576 - 32768) return 0;
          const data = new Uint8Array(bytes.subarray(0, 16384));
          crypto.void.ERR_clear_error();
          const count = ssl.SSL_write(session, data.buffer, data.length);
          if (count > 0) return count;
          failed(count, 'write'); return 0;
        },
        drain() {
          const size = Math.min(65536, pending(output));
          if (!size) return null;
          const bytes = new Uint8Array(size);
          const count = crypto.BIO_read(output, bytes.buffer, size);
          if (count <= 0) throw Error('Cannot drain TLS output');
          return bytes.subarray(0, count);
        },
        shutdown() {
          crypto.void.ERR_clear_error();
          const status = ssl.SSL_shutdown(session);
          if (status < 0) failed(status, 'shutdown');
          return status >= 0; // close_notify was sent; peer reply may arrive later.
        },
        getPeerCertificate() {
          const cert = ssl.ptr.SSL_get1_peer_certificate(session);
          if (Native.isNull(cert)) return {};
          try {
            const size = crypto.i2d_X509(cert, null), raw = new Uint8Array(size);
            const pointer = new BigUint64Array([Native.address(raw.buffer)]);
            if (crypto.i2d_X509(cert, pointer.buffer) !== size) throw Error('Cannot encode peer certificate');
            const digest = new Uint8Array(32), length = new Uint32Array(1);
            checked(crypto.X509_digest(cert, crypto.ptr.EVP_sha256(), digest.buffer, length.buffer), 'certificate fingerprint');
            return {raw, fingerprint256: Array.from(digest, byte => byte.toString(16).padStart(2, '0').toUpperCase()).join(':')};
          } finally { crypto.void.X509_free(cert); }
        },
        close() { if (!disposed) { disposed = true; ssl.void.SSL_free(session); } },
      };
      return result;
    },
  };
}
