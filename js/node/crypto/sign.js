import { signature } from './adapter/adapter.js';
import { Buffer } from '../buffer.js';
import { arrayBuffer, asBytes } from '../data.js';
import { NodeError } from '../errors.js';

function pemBytes(key) {
  if (key && typeof key === 'object' && !ArrayBuffer.isView(key) && !(key instanceof ArrayBuffer)) {
    if (Object.keys(key).some(name => name !== 'key' && name !== 'format') || (key.format && key.format !== 'pem'))
      throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', 'Only unencrypted PEM signature keys are supported');
    key = key.key;
  }
  return arrayBuffer(asBytes(key));
}
function operate(algorithm, data, key, signed) {
  if (!['linux', 'windows', 'macos'].includes(nicotine.platform)) throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', 'Native signatures are not implemented on this platform');
  if (algorithm !== null && algorithm !== undefined && typeof algorithm !== 'string') throw new TypeError('Invalid signature algorithm');
  const result = signature(algorithm ?? null, arrayBuffer(asBytes(data)), pemBytes(key),
    signed === undefined ? undefined : arrayBuffer(asBytes(signed)));
  return signed === undefined ? Buffer.from(result) : result;
}
export function sign(algorithm, data, key) { return operate(algorithm, data, key); }
export function verify(algorithm, data, key, signed) {
  if (signed === undefined) throw new TypeError('A signature is required');
  return operate(algorithm, data, key, signed);
}
function collector(algorithm, verifying) {
  const chunks = [];
  let complete = false;
  const take = () => {
    if (complete) throw new NodeError('ERR_CRYPTO_INVALID_STATE', 'Signature operation already completed');
    complete = true;
    const data = Buffer.concat(chunks);
    chunks.length = 0;
    return data;
  };
  const operation = {
    update(data, encoding) {
      if (complete) throw new NodeError('ERR_CRYPTO_INVALID_STATE', 'Signature operation already completed');
      chunks.push(Buffer.from(typeof data === 'string' ? Buffer.from(data, encoding || 'utf8') : asBytes(data)));
      return this;
    },
  };
  if (verifying) operation.verify = (key, signed, encoding) => verify(algorithm, take(), key,
    typeof signed === 'string' ? Buffer.from(signed, encoding || 'utf8') : signed);
  else operation.sign = (key, encoding) => {
    const result = sign(algorithm, take(), key);
    return encoding ? result.toString(encoding) : result;
  };
  return operation;
}
export function createSign(algorithm) { return collector(algorithm, false); }
export function createVerify(algorithm) { return collector(algorithm, true); }
