import { Java } from '../../../jni/java.js';

// Runs on a temporary worker thread; platform certificate and hostname checks
// remain enabled. Redirects are returned to the caller rather than followed.
export default function fetchWorker({url, maximum, timeout, method = 'GET', headers = {}, body}) {
  const elapsedMillis = Java.type('android/os/SystemClock').staticMethod('elapsedRealtime', '()J');
  const deadline = Number(elapsedMillis()) + timeout;
  const URL = Java.type('java/net/URL');
  const Connection = Java.type('java/net/HttpURLConnection');
  const Input = Java.type('java/io/InputStream');
  const Output = Java.type('java/io/ByteArrayOutputStream');
  let address, connection, stream, output, chunk, bytes;
  try {
    address = URL.constructor('(Ljava/lang/String;)V')(url);
    connection = URL.method('openConnection', '()Ljava/net/URLConnection;')(address);
    Connection.method('setInstanceFollowRedirects', '(Z)V')(connection, false);
    Connection.method('setConnectTimeout', '(I)V')(connection, Math.min(timeout, 10000));
    Connection.method('setReadTimeout', '(I)V')(connection, Math.min(timeout, 10000));
    Connection.method('setUseCaches', '(Z)V')(connection, false);
    Connection.method('setRequestProperty', '(Ljava/lang/String;Ljava/lang/String;)V')(connection, 'Cache-Control', 'no-cache');
    Connection.method('setRequestMethod', '(Ljava/lang/String;)V')(connection, method);
    for (const [name, value] of Object.entries(headers))
      Connection.method('setRequestProperty', '(Ljava/lang/String;Ljava/lang/String;)V')(connection, name, value);
    if (body !== undefined) {
      Connection.method('setDoOutput', '(Z)V')(connection, true);
      const outputStream = Connection.method('getOutputStream', '()Ljava/io/OutputStream;')(connection);
      const text = Java.type('java/lang/String').constructor('(Ljava/lang/String;)V')(body);
      let data;
      try {
        data = Java.type('java/lang/String').method('getBytes', '(Ljava/lang/String;)[B')(text, 'UTF-8');
        Java.type('java/io/OutputStream').method('write', '([B)V')(outputStream, data);
      } finally {
        try { Java.type('java/io/OutputStream').method('close', '()V')(outputStream); }
        finally { Java.release(outputStream); Java.release(text); if (data) Java.release(data); }
      }
    }
    const status = Connection.method('getResponseCode', '()I')(connection);
    if (Number(elapsedMillis()) >= deadline) throw Error('Fetch timed out');
    stream = status >= 400 ? Connection.method('getErrorStream', '()Ljava/io/InputStream;')(connection)
      : Connection.method('getInputStream', '()Ljava/io/InputStream;')(connection);
    output = Output.constructor('()V')();
    if (stream) {
      chunk = Java.array('[B', Array(8192).fill(0));
      const read = Input.method('read', '([B)I');
      const write = Output.method('write', '([BII)V');
      let total = 0;
      for (;;) {
        const remaining = deadline - Number(elapsedMillis());
        if (remaining <= 0) throw Error('Fetch timed out');
        Connection.method('setReadTimeout', '(I)V')(connection, Math.min(remaining, 10000));
        const count = read(stream, chunk);
        if (Number(elapsedMillis()) >= deadline) throw Error('Fetch timed out');
        if (count < 0) break;
        total += count;
        if (total > maximum) throw Error('Fetch response is too large');
        if (count) write(output, chunk, 0, count);
      }
    }
    bytes = Output.method('toByteArray', '()[B')(output);
    const base64 = Java.type('android/util/Base64').staticMethod('encodeToString', '([BI)Ljava/lang/String;')(bytes, 2);
    return {status, base64};
  } finally {
    if (stream) { try { Input.method('close', '()V')(stream); } catch (_) {} finally { Java.release(stream); } }
    if (connection) { try { Connection.method('disconnect', '()V')(connection); } catch (_) {} finally { Java.release(connection); } }
    for (const value of [bytes, chunk, output, address]) if (value) Java.release(value);
  }
}
