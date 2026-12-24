import {Java} from '../../../jni/java.js';

const deviceType = Java.type('android/bluetooth/BluetoothDevice');

export function computerName(device, announcedName) {
  const supportsAlias = Java.type('android/os/Build$VERSION').staticField('SDK_INT','I')() >= 30;
  const readable = value => {
    const name = value?.trim();
    return name && !/^(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(name) ? name : '';
  };
  return (supportsAlias && readable(deviceType.method('getAlias', '()Ljava/lang/String;')(device))) ||
    readable(announcedName) || readable(deviceType.method('getName', '()Ljava/lang/String;')(device));
}
