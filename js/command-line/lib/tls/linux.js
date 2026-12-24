import { openssl } from './openssl.js';
import { gnutls } from './gnutls.js';

let provider;
export function wrapTLS(socket, hostname, options) {
  if (!provider) {
    // Select a provider before any handshake. A verification/network failure
    // never triggers fallback to a different library or verification policy.
    try {
      const library = Native.library('libssl.so.3');
      const method = library.ptr.TLS_client_method();
      if (Native.isNull(method)) throw Error('No OpenSSL client method');
      provider = (...args) => openssl(library, method, ...args);
    } catch (_) {
      try {
        const library = Native.library('libgnutls.so.30');
        if (!library.str.gnutls_check_version('3.6.0') || library.gnutls_global_init() < 0)
          throw Error('GnuTLS 3.6 or later is required');
        provider = (...args) => gnutls(library, ...args);
      } catch (_) {
        throw Error('TLS needs OpenSSL 3 (libssl.so.3) or GnuTLS 3.6+ (libgnutls.so.30), and CA certificates');
      }
    }
  }
  return provider(socket, hostname, options);
}
