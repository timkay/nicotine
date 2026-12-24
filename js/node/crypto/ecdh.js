import * as backend from './adapter/adapter.js';
import {Buffer} from '../buffer.js';
import {arrayBuffer, asBytes} from '../data.js';
import {NodeError} from '../errors.js';
const curves = ['prime256v1', 'secp384r1', 'secp521r1'];
export function getCurves() { return ['linux', 'windows', 'macos'].includes(nicotine.platform) ? [...curves] : []; }
const bytes = (value, encoding) => typeof value === 'string' ? Buffer.from(value, encoding || 'utf8') : Buffer.from(asBytes(value));
const encoded = (value, encoding) => encoding ? Buffer.from(value).toString(encoding) : Buffer.from(value);
export function createECDH(curve) {
  if (!getCurves().includes(curve)) throw new NodeError('ERR_CRYPTO_INVALID_CURVE', 'Unsupported curve: ' + curve);
  let secret;
  function requireSecret() { if (!secret) throw new NodeError('ERR_CRYPTO_INVALID_STATE', 'Private key is not set'); return nicotine.platform !== 'linux' ? secret : arrayBuffer(secret); }
  return {
    generateKeys(encoding, format) { secret = backend.privateKey(curve); return this.getPublicKey(encoding, format); },
    setPrivateKey(value, encoding) {
      if (nicotine.platform !== 'linux') throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', 'Native ECDH currently supports generated keys only');
      const candidate = bytes(value, encoding);
      if (!candidate.length || candidate.length > 66) throw new RangeError('Invalid private key length');
      backend.publicKey(curve, arrayBuffer(candidate), 4); // Validate before replacing existing key.
      let first = 0;
      while (first < candidate.length - 1 && candidate[first] === 0) first++;
      secret = Buffer.from(candidate.subarray(first));
      return this;
    },
    getPrivateKey(encoding) { requireSecret(); return encoded(nicotine.platform !== 'linux' ? backend.privateScalar(curve, secret) : secret, encoding); },
    getPublicKey(encoding, format = 'uncompressed') {
      const conversion = {compressed: 2, uncompressed: 4, hybrid: 6}[format];
      if (!conversion) throw new TypeError('Invalid public key format');
      return encoded(backend.publicKey(curve, requireSecret(), conversion), encoding);
    },
    computeSecret(peer, inputEncoding, outputEncoding) {
      return encoded(backend.sharedSecret(curve, requireSecret(), arrayBuffer(bytes(peer, inputEncoding))), outputEncoding);
    },
  };
}
