// Synthetic Android validation: isolated file, preferences and Keystore alias.
// The existing vault is opened read-only and compared without reporting codes.
import {Java} from '../../../../jni/java.js';
import {Vault} from '../vault.js';

export function probeVault(existingSnapshot, requireUnlocked) {
  const context = Java.host;
  const options = {filename:'authenticator-vault-probe.dat', keyPrefix:'secure-input-probe-', preferencesName:'authenticator-vault-probe'};
  const expected = [{id:'synthetic', label:'Test', secret:'MY', type:'hotp', algorithm:'SHA1', digits:6, period:30, counter:'9007199254740993'}];
  const equivalent = (left, right) => left.length === right.length && left.every((item, index) => {
    const keys = Object.keys(item);
    return keys.length === Object.keys(right[index]).length && keys.every(key => item[key] === right[index][key]);
  });
  let first, second, existing;
  try {
    first = new Vault(context, requireUnlocked, options);
    first.save(expected); first.close(); first = null;
    second = new Vault(context, requireUnlocked, options);
    const actual = second.snapshot();
    if (!equivalent(actual, expected)) throw Error('Synthetic vault mismatch: ' + JSON.stringify(actual));
    second.close(); second = null;
    existing = new Vault(context, requireUnlocked);
    const old = existingSnapshot(), current = existing.snapshot();
    if (!equivalent(current, old)) throw Error('Existing vault differs');
    return 'Synthetic vault round trip and existing vault read passed';
  } finally {
    if (first) first.close(); if (second) second.close(); if (existing) existing.close();
    const contextType = Java.type('android/content/Context'), fileType = Java.type('java/io/File');
    const folder = contextType.method('getNoBackupFilesDir','()Ljava/io/File;')(context);
    const file = fileType.constructor('(Ljava/io/File;Ljava/lang/String;)V')(folder, options.filename);
    const backup = fileType.constructor('(Ljava/lang/String;)V')(fileType.method('getPath','()Ljava/lang/String;')(file) + '.bak');
    fileType.method('delete','()Z')(file); fileType.method('delete','()Z')(backup);
    Java.release(backup); Java.release(file); Java.release(folder);
    contextType.method('deleteSharedPreferences','(Ljava/lang/String;)Z')(context, options.preferencesName);
    const storeType = Java.type('java/security/KeyStore');
    const store = storeType.staticMethod('getInstance','(Ljava/lang/String;)Ljava/security/KeyStore;')('AndroidKeyStore');
    try {
      storeType.method('load','(Ljava/security/KeyStore$LoadStoreParameter;)V')(store, null);
      const enumeration = storeType.method('aliases','()Ljava/util/Enumeration;')(store);
      const enumerationType = Java.type('java/util/Enumeration');
      try {
        while (enumerationType.method('hasMoreElements','()Z')(enumeration)) {
          const alias = enumerationType.method('nextElement','()Ljava/lang/Object;')(enumeration);
          if (alias.startsWith(options.keyPrefix)) storeType.method('deleteEntry','(Ljava/lang/String;)V')(store, alias);
        }
      } finally { Java.release(enumeration); }
    } finally { Java.release(store); }
  }
}
