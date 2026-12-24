import { Java } from '../../jni/java.js';

export function siteLocalAddress() {
  const interfaceType = Java.type('java/net/NetworkInterface');
  const enumerationType = Java.type('java/util/Enumeration');
  const addressType = Java.type('java/net/InetAddress');
  const interfaces = interfaceType.staticMethod('getNetworkInterfaces', '()Ljava/util/Enumeration;')();
  const more = enumerationType.method('hasMoreElements', '()Z');
  const next = enumerationType.method('nextElement', '()Ljava/lang/Object;');
  try {
    while (interfaces && more(interfaces)) {
      const network = next(interfaces);
      let addresses;
      try {
        addresses = interfaceType.method('getInetAddresses', '()Ljava/util/Enumeration;')(network);
        while (more(addresses)) {
          const address = next(addresses);
          try {
            const host = addressType.method('getHostAddress', '()Ljava/lang/String;')(address);
            if (/^\d+\.\d+\.\d+\.\d+$/.test(host) &&
                addressType.method('isSiteLocalAddress', '()Z')(address)) return host;
          } finally { Java.release(address); }
        }
      } finally { if (addresses) Java.release(addresses); Java.release(network); }
    }
    return '';
  } finally { if (interfaces) Java.release(interfaces); }
}
