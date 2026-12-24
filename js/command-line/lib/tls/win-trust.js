import { wide } from '../../../nicotine/text.js';
import { bytesOf } from '../../../bytes.js';
import { certificates } from './certificates.js';
import { numericAddress, verifyIPAddress } from './win-ip.js';

export function verifyPeer(api, security, context, hostname, caFile) {
  const libc = Native.library('msvcrt.dll');
  const output = new BigUint64Array(1);
  if (security.QueryContextAttributesW(context, 0x53, output.buffer)) throw Error('TLS peer has no certificate');
  const certificate = Native.pointer(output[0]);
  let store = null, engine = null, chain = null;
  const check = (result, operation) => { if (!result) throw Error('TLS ' + operation + ' failed'); };
  try {
    if (caFile) {
      store = api.ptr.CertOpenStore(2n, 0, 0n, 0x2000, null); // Private in-memory store.
      check(!Native.isNull(store), 'CA store');
      for (const bytes of certificates(caFile))
        check(api.CertAddEncodedCertificateToStore(store, 1, bytes.buffer, bytes.length, 4, null), 'CA certificate');
      // Windows 7+ CERT_CHAIN_ENGINE_CONFIG (64-bit): hExclusiveRoot at
      // offset 64. The 80-byte layout omits the unused Windows 8 flags field.
      const config = new ArrayBuffer(80), fields = new DataView(config);
      fields.setUint32(0, 80, true);
      fields.setBigUint64(64, Native.address(store), true);
      check(api.CertCreateCertificateChainEngine(config, output.buffer), 'exclusive CA chain engine');
      engine = Native.pointer(output[0]);
    }
    const certContext = new ArrayBuffer(40);
    libc.ptr.memcpy(certContext, certificate, 40n);
    const intermediates = Native.pointer(new DataView(certContext).getBigUint64(32, true));
    // Request server authentication usage when building the chain.
    const oid = bytesOf('1.3.6.1.5.5.7.3.1\0');
    const usages = new BigUint64Array([Native.address(oid.buffer)]);
    const parameters = new ArrayBuffer(32), fields = new DataView(parameters);
    fields.setUint32(0, 32, true);
    fields.setUint32(16, 1, true);
    fields.setBigUint64(24, Native.address(usages.buffer), true);
    // Use installed roots and the supplied chain; do not fetch AIA/root updates.
    check(api.CertGetCertificateChain(engine, certificate, null, intermediates,
      parameters, 0x2104, null, output.buffer), 'certificate chain');
    chain = Native.pointer(output[0]);
    // Building a chain can succeed even when its trust status reports errors.
    const chainHeader = new ArrayBuffer(12);
    libc.ptr.memcpy(chainHeader, chain, 12n);
    const chainError = new DataView(chainHeader).getUint32(4, true);
    if (chainError) throw Error('TLS certificate chain verification failed (Windows 0x' + chainError.toString(16) + ')');
    const address = numericAddress(hostname);
    if (address) verifyIPAddress(api, certificate, address);
    const name = wide(hostname);
    const sslPolicy = new ArrayBuffer(24), ssl = new DataView(sslPolicy);
    ssl.setUint32(0, 24, true); ssl.setUint32(4, 2, true); // AUTHTYPE_SERVER
    // Crypt32's SSL name policy is for DNS names. For numeric hosts we have
    // already required an exact binary IP SAN match above. Keep every other
    // SSL policy check, and leave the normal DNS path unchanged.
    if (address) ssl.setUint32(8, 0x1000, true); // Name check replaced by IP SAN verification.
    ssl.setBigUint64(16, Native.address(name), true);
    const policy = new ArrayBuffer(16), policyFields = new DataView(policy);
    policyFields.setUint32(0, 16, true);
    policyFields.setBigUint64(8, Native.address(sslPolicy), true);
    const status = new ArrayBuffer(24), result = new DataView(status);
    result.setUint32(0, 24, true);
    check(api.CertVerifyCertificateChainPolicy(4n, chain, policy, status), 'certificate policy');
    if (result.getUint32(4, true))
      throw Error('TLS certificate or hostname verification failed (Windows 0x' + result.getUint32(4, true).toString(16) + ')');
  } finally {
    if (!Native.isNull(chain)) api.void.CertFreeCertificateChain(chain);
    if (!Native.isNull(engine)) api.void.CertFreeCertificateChainEngine(engine);
    if (!Native.isNull(store)) api.CertCloseStore(store, 0);
    api.CertFreeCertificateContext(certificate);
  }
}
