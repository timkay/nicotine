import {Java} from '../../../jni/java.js';

// The content provider may block, so only the picker runs on the UI thread.
export default function documentIO({mode, bytes}, [context, uri]) {
  const resolver = Java.type('android/content/Context').method('getContentResolver',
    '()Landroid/content/ContentResolver;')(context);
  const resolverType = Java.type('android/content/ContentResolver');
  let stream, chunk;
  try {
    if (mode === 'write') {
      stream = resolverType.method('openOutputStream', '(Landroid/net/Uri;Ljava/lang/String;)Ljava/io/OutputStream;')(resolver, uri, 'wt');
      if (!stream) throw Error('No document output');
      chunk = Java.array('[B', bytes);
      Java.type('java/io/OutputStream').method('write', '([B)V')(stream, chunk);
      return null;
    }
    stream = resolverType.method('openInputStream', '(Landroid/net/Uri;)Ljava/io/InputStream;')(resolver, uri);
    if (!stream) throw Error('No document input');
    const read = Java.type('java/io/InputStream').method('read', '([B)I');
    chunk = Java.array('[B', Array(8192).fill(0));
    const result = [];
    for (;;) {
      const count = read(stream, chunk);
      if (count < 0) break;
      if (result.length + count > 40 + 1024 * 1024 + 16) throw Error('Backup is too large');
      for (const value of Java.elements('[B', chunk).slice(0, count)) result.push(value & 255);
    }
    return result;
  } finally {
    try {
      if (stream) Java.type(mode === 'write' ? 'java/io/OutputStream' : 'java/io/InputStream').method('close', '()V')(stream);
    } finally {
      if (stream) Java.release(stream);
      if (chunk) {
        try { Java.type('java/util/Arrays').staticMethod('fill', '([BB)V')(chunk, 0); }
        finally { Java.release(chunk); }
      }
      if (bytes) bytes.fill(0);
      Java.release(resolver);
    }
  }
}
