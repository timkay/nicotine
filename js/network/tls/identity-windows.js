import { randomBytes } from '../../secure-random/random.js';
import { wide } from '../../nicotine/text.js';
const cng = Native.library('ncrypt.dll');
const crypto = Native.library('crypt32.dll');
const advapi = Native.library('advapi32.dll');
const kernel = Native.library('kernel32.dll');
const libc = Native.library('msvcrt.dll');
const providerName = wide('Microsoft Software Key Storage Provider');
function check(status, label) {
  if (status) throw Error(label + ' (0x' + (status >>> 0).toString(16) + ')');
}
function randomName() {
  const bytes = randomBytes(24);
  return wide('nicotine-tls-' + Array.from(bytes, n => n.toString(16).padStart(2, '0')).join(''));
}
// A protected DACL grants only the current token user access, without inherited ACEs.
function restrictKey(key) {
  const token = new BigUint64Array(1), needed = new Uint32Array(1);
  if (!advapi.OpenProcessToken(kernel.ptr.GetCurrentProcess(), 8, token.buffer)) throw Error('Open token');
  let sidText = 0n, descriptor = 0n;
  try {
    advapi.GetTokenInformation(token[0], 1, null, 0, needed.buffer);
    const user = new ArrayBuffer(needed[0]);
    if (!advapi.GetTokenInformation(token[0], 1, user, user.byteLength, needed.buffer)) throw Error('Token user');
    const output = new BigUint64Array(1);
    if (!advapi.ConvertSidToStringSidW(Native.pointer(new DataView(user).getBigUint64(0, true)), output.buffer)) throw Error('User SID');
    sidText = output[0];
    const length = libc.u64.wcslen(Native.pointer(sidText));
    const text = new Uint16Array(Number(length));
    libc.ptr.memcpy(text.buffer, Native.pointer(sidText), length * 2n);
    const sid = String.fromCharCode(...text);
    if (!advapi.ConvertStringSecurityDescriptorToSecurityDescriptorW(wide('O:' + sid + 'D:P(A;;GA;;;' + sid + ')'), 1, output.buffer, needed.buffer)) throw Error('Key DACL');
    descriptor = output[0];
    check(cng.NCryptSetProperty(key, wide('Security Descr'), Native.pointer(descriptor), needed[0], 4), 'Protect key ACL');
  } finally {
    if (descriptor) kernel.ptr.LocalFree(Native.pointer(descriptor));
    if (sidText) kernel.ptr.LocalFree(Native.pointer(sidText));
    kernel.CloseHandle(token[0]);
  }
}
export function importIdentityKey(der) {
  let provider = 0n, key = 0n;
  const output = new BigUint64Array(1), name = randomName();
  try {
    check(cng.NCryptOpenStorageProvider(output.buffer, providerName, 0), 'Open identity provider');
    provider = output[0];
    // NCryptBufferDesc containing NCRYPTBUFFER_PKCS_KEY_NAME (45).
    const item = new ArrayBuffer(16), fields = new DataView(item);
    fields.setUint32(0, name.byteLength, true);
    fields.setUint32(4, 45, true);
    fields.setBigUint64(8, Native.address(name), true);
    const descriptor = new ArrayBuffer(16), header = new DataView(descriptor);
    header.setUint32(4, 1, true);
    header.setBigUint64(8, Native.address(item), true);
    check(cng.NCryptImportKey(provider, 0n, wide('PKCS8_PRIVATEKEY'), descriptor, output.buffer, der.buffer, der.length, 0x440), 'Import named key');
    key = output[0];
    restrictKey(key);
    check(cng.NCryptFinalizeKey(key, 0x40), 'Finalize named key');
    return {provider, key, name, providerName};
  } catch (error) {
    const deletion = key ? cng.NCryptDeleteKey(key, 0) : 0;
    if (deletion) cng.NCryptFreeObject(key);
    if (provider) cng.NCryptFreeObject(provider);
    if (deletion) {
      const container = String.fromCharCode(...new Uint16Array(name).slice(0, -1));
      throw Error(String(error) + '; native key cleanup failed for ' + container +
        ' (0x' + (deletion >>> 0).toString(16) + ')');
    }
    throw error;
  }
}
function encodePem(bytes, label) {
  const size = new Uint32Array(1);
  if (!crypto.CryptBinaryToStringW(bytes.buffer, bytes.length, 1, null, size.buffer)) throw Error('PEM size');
  const text = new Uint16Array(size[0]);
  if (!crypto.CryptBinaryToStringW(bytes.buffer, bytes.length, 1, text.buffer, size.buffer)) throw Error('PEM encode');
  const base64 = String.fromCharCode(...text.slice(0, size[0])).replace(/\0/g, '').replace(/\r\n/g, '\n').trim();
  return '-----BEGIN ' + label + '-----\n' + base64 + '\n-----END ' + label + '-----\n';
}
// DER construction is encoding only. CNG generates keys; Crypt32 signs certificates.
function der(tag, values) { return new Uint8Array([tag, values.length, ...values]); }
export function createIdentity() {
  let provider = 0n, key = 0n, certificate = null;
  const output = new BigUint64Array(1);
  let privateDer;
  try {
    check(cng.NCryptOpenStorageProvider(output.buffer, providerName, 0), 'Identity provider');
    provider = output[0];
    check(cng.NCryptCreatePersistedKey(provider, output.buffer, wide('RSA'), null, 0, 0), 'Generate RSA key');
    key = output[0];
    check(cng.NCryptSetProperty(key, wide('Length'), new Uint32Array([2048]).buffer, 4, 0), 'RSA length');
    check(cng.NCryptSetProperty(key, wide('Export Policy'), new Uint32Array([3]).buffer, 4, 0), 'Memory export policy');
    check(cng.NCryptFinalizeKey(key, 0), 'Generate identity');
    const subject = der(0x30, der(0x31, der(0x30, [...der(6, [85,4,3]), ...der(12, [...'localhost'].map(c => c.charCodeAt(0)))])));
    const subjectBlob = new ArrayBuffer(16), subjectFields = new DataView(subjectBlob);
    subjectFields.setUint32(0, subject.length, true);
    subjectFields.setBigUint64(8, Native.address(subject.buffer), true);
    const oid = new Uint8Array([... '1.2.840.113549.1.1.11'].map(c => c.charCodeAt(0)).concat(0));
    const algorithm = new ArrayBuffer(24);
    new DataView(algorithm).setBigUint64(0, Native.address(oid.buffer), true);
    const san = der(0x30, [...der(0x82, [...'localhost'].map(c => c.charCodeAt(0))), ...der(0x87, [127,0,0,1]), ...der(0x87, [...new Uint8Array(15),1])]);
    const sanOid = new Uint8Array([50,46,53,46,50,57,46,49,55,0]);
    const extension = new ArrayBuffer(32), ext = new DataView(extension);
    ext.setBigUint64(0, Native.address(sanOid.buffer), true);
    ext.setUint32(16, san.length, true);
    ext.setBigUint64(24, Native.address(san.buffer), true);
    const extensions = new ArrayBuffer(16), exts = new DataView(extensions);
    exts.setUint32(0, 1, true);
    exts.setBigUint64(8, Native.address(extension), true);
    const now = new Date(), end = new Date(now);
    end.setUTCFullYear(end.getUTCFullYear() + 1);
    function systemTime(date) { return new Uint16Array([date.getUTCFullYear(), date.getUTCMonth()+1, date.getUTCDay(), date.getUTCDate(), date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds(), 0]).buffer; }
    certificate = crypto.ptr.CertCreateSelfSignCertificate(key, subjectBlob, 2, null, algorithm, systemTime(now), systemTime(end), extensions);
    if (Native.isNull(certificate)) { certificate = null; throw Error('Create self-signed certificate: ' + kernel.GetLastError()); }
    const certFields = new ArrayBuffer(24);
    libc.ptr.memcpy(certFields, certificate, 24n);
    const certView = new DataView(certFields), certDer = new Uint8Array(certView.getUint32(16, true));
    libc.ptr.memcpy(certDer.buffer, Native.pointer(certView.getBigUint64(8, true)), BigInt(certDer.length));
    const length = new Uint32Array(1);
    check(cng.NCryptExportKey(key, 0n, wide('PKCS8_PRIVATEKEY'), null, null, 0, length.buffer, 0), 'Private export size');
    privateDer = new Uint8Array(length[0]);
    check(cng.NCryptExportKey(key, 0n, wide('PKCS8_PRIVATEKEY'), null, privateDer.buffer, privateDer.length, length.buffer, 0), 'Private export');
    return {cert: encodePem(certDer, 'CERTIFICATE'), key: encodePem(privateDer, 'PRIVATE KEY')};
  } finally {
    privateDer?.fill(0);
    if (certificate) crypto.CertFreeCertificateContext(certificate);
    if (key) cng.NCryptFreeObject(key);
    if (provider) cng.NCryptFreeObject(provider);
  }
}

