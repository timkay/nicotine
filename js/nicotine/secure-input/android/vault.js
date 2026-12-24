import {Java} from '../../../jni/java.js';
import {encodeUTF8, decodeUTF8} from '../../../utf8.js';

const KEY_PREFIX = 'secure-records-v2-';
const MAX_STORAGE_BYTES = 1024 * 1024;
const type = name => Java.type(name);
const release = value => { if (value !== null && value !== undefined) Java.release(value); };
const bytes = values => Java.array('[B', values);
const unsigned = array => Java.elements('[B', array).map(value => value & 255);
const wipe = array => { if (array) type('java/util/Arrays').staticMethod('fill','([BB)V')(array, 0); };

// JNI arrays and worker JSON both require ordinary byte arrays.
export function encodeText(text) {
  const encoded = encodeUTF8(text);
  try { return Array.from(encoded); } finally { encoded.fill(0); }
}
function encode64(values) {
  const data = bytes(values);
  try { return type('android/util/Base64').staticMethod('encodeToString','([BI)Ljava/lang/String;')(data, 2); }
  finally { wipe(data); release(data); }
}
function decode64(text) {
  const data = type('android/util/Base64').staticMethod('decode','(Ljava/lang/String;I)[B')(text, 2);
  try { return unsigned(data); } finally { wipe(data); release(data); }
}
function uuid() {
  const uuidType = type('java/util/UUID');
  const value = uuidType.staticMethod('randomUUID','()Ljava/util/UUID;')();
  try { return uuidType.method('toString','()Ljava/lang/String;')(value); }
  finally { release(value); }
}
function asRecords(document, decimalField) {
  // Java's JSON parser reads 64-bit counters without rounding them. Everything
  // after this boundary keeps counters as decimal strings.
  const arrayType = type('org/json/JSONArray'), itemType = type('org/json/JSONObject');
  const source = arrayType.constructor('(Ljava/lang/String;)V')(document), records = [];
  try {
    const count = arrayType.method('length','()I')(source);
    for (let index = 0; index < count; index++) {
      const item = arrayType.method('getJSONObject','(I)Lorg/json/JSONObject;')(source, index);
      try {
        const record = JSON.parse(itemType.method('toString','()Ljava/lang/String;')(item));
        // getLong() on Android may parse a string through double and lose
        // precision. getString() preserves both stored longs and strings.
        record[decimalField] = itemType.method('getString','(Ljava/lang/String;)Ljava/lang/String;')(item, decimalField);
        if (!/^\d+$/.test(record[decimalField]) || BigInt(record[decimalField]) > 9223372036854775807n)
          throw Error('Invalid integer field');
        records.push(record);
      } finally { release(item); }
    }
    return records;
  } finally { release(source); }
}
function storage(context, filename) {
  const contextType = type('android/content/Context'), fileType = type('java/io/File');
  const folder = contextType.method('getNoBackupFilesDir','()Ljava/io/File;')(context);
  const file = fileType.constructor('(Ljava/io/File;Ljava/lang/String;)V')(folder, filename);
  try { return type('android/util/AtomicFile').constructor('(Ljava/io/File;)V')(file); }
  finally { release(file); release(folder); }
}
function fileExists(atomic) {
  const atomicType = type('android/util/AtomicFile'), fileType = type('java/io/File');
  const file = atomicType.method('getBaseFile','()Ljava/io/File;')(atomic);
  let backup;
  try {
    if (fileType.method('exists','()Z')(file)) return true;
    const path = fileType.method('getPath','()Ljava/lang/String;')(file);
    backup = fileType.constructor('(Ljava/lang/String;)V')(path + '.bak');
    return Boolean(fileType.method('exists','()Z')(backup));
  } finally { release(backup); release(file); }
}
export function hasAccounts(context) {
  const atomic = storage(context, 'authenticator.dat');
  try {
    if (!fileExists(atomic)) return false;
    const preferences = type('android/content/Context').method('getSharedPreferences','(Ljava/lang/String;I)Landroid/content/SharedPreferences;')(context, 'authenticator', 0);
    try { return type('android/content/SharedPreferences').method('getInt','(Ljava/lang/String;I)I')(preferences, 'count', 1) > 0; }
    finally { release(preferences); }
  } finally { release(atomic); }
}
export function readRecords(document, list, decimalField) {
  const type = Java.type('org/json/JSONObject');
  const object = type.constructor('(Ljava/lang/String;)V')(document);
  let array;
  try {
    const version = type.method('getInt','(Ljava/lang/String;)I')(object, 'version');
    array = type.method('getJSONArray','(Ljava/lang/String;)Lorg/json/JSONArray;')(object, list);
    const text = Java.type('org/json/JSONArray').method('toString','()Ljava/lang/String;')(array);
    return {version, records:asRecords(text, decimalField)};
  } finally { release(array); release(object); }
}
function readAtomic(atomic) {
  const atomicType = type('android/util/AtomicFile'), streamType = type('java/io/InputStream');
  const input = atomicType.method('openRead','()Ljava/io/FileInputStream;')(atomic);
  const chunk = bytes(Array(4096).fill(0)), output = [];
  try {
    for (;;) {
      const count = streamType.method('read','([B)I')(input, chunk);
      if (count < 0) break;
      if (output.length + count > MAX_STORAGE_BYTES) throw Error('Authenticator file is too large');
      output.push(...unsigned(chunk).slice(0, count));
    }
    return output;
  } finally { streamType.method('close','()V')(input); wipe(chunk); release(chunk); release(input); }
}
function writeAtomic(atomic, data) {
  const atomicType = type('android/util/AtomicFile');
  const output = atomicType.method('startWrite','()Ljava/io/FileOutputStream;')(atomic);
  const document = bytes(data);
  try {
    type('java/io/OutputStream').method('write','([B)V')(output, document);
    atomicType.method('finishWrite','(Ljava/io/FileOutputStream;)V')(atomic, output);
  } catch (error) {
    atomicType.method('failWrite','(Ljava/io/FileOutputStream;)V')(atomic, output);
    throw error;
  } finally { wipe(document); release(document); release(output); }
}
function keyStore() {
  const storeType = type('java/security/KeyStore');
  const store = storeType.staticMethod('getInstance','(Ljava/lang/String;)Ljava/security/KeyStore;')('AndroidKeyStore');
  try { storeType.method('load','(Ljava/security/KeyStore$LoadStoreParameter;)V')(store, null); return store; }
  catch (error) { release(store); throw error; }
}
function cipher(mode, key, data, associated) {
  const cipherType = type('javax/crypto/Cipher');
  const instance = cipherType.staticMethod('getInstance','(Ljava/lang/String;)Ljavax/crypto/Cipher;')('AES/GCM/NoPadding');
  let parameters, input, aad, result, iv;
  try {
    let content = data;
    if (mode === 2) {
      if (data.length < 28) throw Error('Invalid encrypted authenticator data');
      iv = bytes(data.slice(0, 12));
      parameters = type('javax/crypto/spec/GCMParameterSpec').constructor('(I[B)V')(128, iv);
      cipherType.method('init','(ILjava/security/Key;Ljava/security/spec/AlgorithmParameterSpec;)V')(instance, mode, key, parameters);
      content = data.slice(12);
    } else cipherType.method('init','(ILjava/security/Key;)V')(instance, mode, key);
    aad = bytes(encodeText(associated)); input = bytes(content);
    cipherType.method('updateAAD','([B)V')(instance, aad);
    result = cipherType.method('doFinal','([B)[B')(instance, input);
    const output = unsigned(result);
    if (mode === 1) {
      iv = cipherType.method('getIV','()[B')(instance);
      const nonce = unsigned(iv);
      if (nonce.length !== 12) throw Error('Unexpected encryption nonce');
      return [...nonce, ...output];
    }
    return output;
  } finally {
    for (const value of [result, input, aad, iv]) { if (value) wipe(value); release(value); }
    release(parameters); release(instance);
  }
}

export class Vault {
  constructor(context, requireUnlocked, {filename = 'authenticator.dat', keyPrefix = KEY_PREFIX, preferencesName = 'authenticator', recovering = false, warning = () => {}} = {}) {
    this.context = context; this.requireUnlocked = requireUnlocked; this.keyPrefix = keyPrefix; this.preferencesName = preferencesName; this.warning = warning;
    this.requireUnlocked();
    this.atomic = storage(context, filename);
    try { this.records = recovering ? [] : this.load(); this.requireUnlocked(); }
    catch (error) { this.close(); throw error; }
  }
  exists() {
    return fileExists(this.atomic);
  }
  wrappingKey() {
    const properties = type('android/security/keystore/KeyProperties');
    const builderType = type('android/security/keystore/KeyGenParameterSpec$Builder');
    const encrypt = properties.staticField('PURPOSE_ENCRYPT','I')(), decrypt = properties.staticField('PURPOSE_DECRYPT','I')();
    const gcm = properties.staticField('BLOCK_MODE_GCM','Ljava/lang/String;')();
    const padding = properties.staticField('ENCRYPTION_PADDING_NONE','Ljava/lang/String;')();
    const builder = builderType.constructor('(Ljava/lang/String;I)V')(this.keyPrefix + this.keyId, encrypt | decrypt);
    const invoke = (name, signature, ...args) => { const result = builderType.method(name, signature)(builder, ...args); release(result); };
    const modes = Java.array('[Ljava/lang/String;', [gcm]);
    const paddings = Java.array('[Ljava/lang/String;', [padding]);
    let spec, generator;
    try {
      const builderResult = 'Landroid/security/keystore/KeyGenParameterSpec$Builder;';
      invoke('setKeySize', '(I)' + builderResult, 256);
      invoke('setBlockModes', '([Ljava/lang/String;)' + builderResult, modes);
      invoke('setEncryptionPaddings', '([Ljava/lang/String;)' + builderResult, paddings);
      invoke('setUserAuthenticationRequired', '(Z)' + builderResult, true);
      const sdk = type('android/os/Build$VERSION').staticField('SDK_INT','I')();
      if (sdk >= 30) {
        const biometric = properties.staticField('AUTH_BIOMETRIC_STRONG','I')();
        const credential = properties.staticField('AUTH_DEVICE_CREDENTIAL','I')();
        invoke('setUserAuthenticationParameters', '(II)' + builderResult, 30, biometric | credential);
      } else invoke('setUserAuthenticationValidityDurationSeconds', '(I)' + builderResult, 30);
      spec = builderType.method('build','()Landroid/security/keystore/KeyGenParameterSpec;')(builder);
      const generatorType = type('javax/crypto/KeyGenerator');
      generator = generatorType.staticMethod('getInstance','(Ljava/lang/String;Ljava/lang/String;)Ljavax/crypto/KeyGenerator;')('AES', 'AndroidKeyStore');
      generatorType.method('init','(Ljava/security/spec/AlgorithmParameterSpec;)V')(generator, spec);
      return generatorType.method('generateKey','()Ljavax/crypto/SecretKey;')(generator);
    } finally { release(generator); release(spec); release(paddings); release(modes); release(builder); }
  }
  establishKey() {
    this.dataKey = bytes(Array(32).fill(0));
    const randomType = type('java/security/SecureRandom'), random = randomType.constructor('()V')();
    let wrapping, rawKey;
    try {
      randomType.method('nextBytes','([B)V')(random, this.dataKey);
      this.keyId = uuid(); wrapping = this.wrappingKey();
      this.header = JSON.stringify({version:2, policy:'authenticated', keyId:this.keyId});
      rawKey = unsigned(this.dataKey);
      this.wrappedKey = encode64(cipher(1, wrapping, rawKey, this.header));
    } catch (error) { wipe(this.dataKey); release(this.dataKey); this.dataKey = null; throw error; }
    finally { if (rawKey) rawKey.fill(0); release(wrapping); release(random); }
  }
  load() {
    if (!this.exists()) { this.establishKey(); return []; }
    const document = readAtomic(this.atomic);
    let plain, store, key, dataKey;
    try {
      const envelope = JSON.parse(decodeUTF8(document));
      this.header = envelope.header;
      const properties = JSON.parse(this.header);
      if (properties.version !== 2 || properties.policy !== 'authenticated') throw Error('Unsupported authenticator storage');
      const uuidType = type('java/util/UUID');
      const parsed = uuidType.staticMethod('fromString','(Ljava/lang/String;)Ljava/util/UUID;')(properties.keyId);
      try { this.keyId = uuidType.method('toString','()Ljava/lang/String;')(parsed); } finally { release(parsed); }
      this.wrappedKey = envelope.wrappedKey;
      store = keyStore();
      key = type('java/security/KeyStore').method('getKey','(Ljava/lang/String;[C)Ljava/security/Key;')(store, this.keyPrefix + this.keyId, null);
      if (!key) throw Error('Authenticator key unavailable. Restore an encrypted backup.');
      dataKey = cipher(2, key, decode64(this.wrappedKey), this.header);
      if (dataKey.length !== 32) throw Error('Invalid authenticator data key');
      this.dataKey = bytes(dataKey);
      const secret = type('javax/crypto/spec/SecretKeySpec').constructor('([BLjava/lang/String;)V')(this.dataKey, 'AES');
      try { plain = cipher(2, secret, decode64(envelope.data), this.header + this.wrappedKey); }
      finally { release(secret); }
      const records = JSON.parse(decodeUTF8(plain));
      if (!Array.isArray(records)) throw Error('Invalid encrypted records');
      return records;
    } finally {
      document.fill(0); if (plain) plain.fill(0); if (dataKey) dataKey.fill(0); release(key); release(store);
    }
  }
  snapshot() {
    this.requireUnlocked();
    if (!this.records) throw Error('Unlock the authenticator again');
    return this.records.map(account => ({...account}));
  }
  save(records) {
    this.requireUnlocked();
    if (!this.records) throw Error('Unlock the authenticator again');
    if (!this.dataKey) this.establishKey();
    const plain = encodeText(JSON.stringify(records));
    let secret;
    try {
      if (plain.length > MAX_STORAGE_BYTES / 2) throw Error('Too many authenticator accounts');
      secret = type('javax/crypto/spec/SecretKeySpec').constructor('([BLjava/lang/String;)V')(this.dataKey, 'AES');
      const encrypted = cipher(1, secret, plain, this.header + this.wrappedKey);
      const document = encodeText(JSON.stringify({header:this.header, wrappedKey:this.wrappedKey, data:encode64(encrypted)}));
      writeAtomic(this.atomic, document);
      this.records = records;
      const preferences = type('android/content/Context').method('getSharedPreferences','(Ljava/lang/String;I)Landroid/content/SharedPreferences;')(this.context, this.preferencesName, 0);
      const editor = type('android/content/SharedPreferences').method('edit','()Landroid/content/SharedPreferences$Editor;')(preferences);
      try {
        const editorType = type('android/content/SharedPreferences$Editor');
        const returned = editorType.method('putInt','(Ljava/lang/String;I)Landroid/content/SharedPreferences$Editor;')(editor, 'count', records.length);
        release(returned); editorType.method('apply','()V')(editor);
      } finally { release(editor); release(preferences); }
      try { this.retireKeys(); }
      catch (_) { this.warning('Accounts saved. Old encryption-key cleanup failed; reopen the app to retry.'); }
    } finally { plain.fill(0); release(secret); }
  }
  retireKeys() {
    const store = keyStore(), storeType = type('java/security/KeyStore');
    const enumeration = storeType.method('aliases','()Ljava/util/Enumeration;')(store);
    const enumerationType = type('java/util/Enumeration');
    try {
      while (enumerationType.method('hasMoreElements','()Z')(enumeration)) {
        const alias = enumerationType.method('nextElement','()Ljava/lang/Object;')(enumeration);
        if (alias.startsWith(this.keyPrefix) && alias !== this.keyPrefix + this.keyId)
          storeType.method('deleteEntry','(Ljava/lang/String;)V')(store, alias);
      }
    } finally { release(enumeration); release(store); }
  }
  close() {
    if (this.dataKey) { wipe(this.dataKey); release(this.dataKey); }
    this.dataKey = null; this.records = null;
    release(this.atomic); this.atomic = null;
  }
}
