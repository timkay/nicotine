import {Java} from '../../../jni/java.js';

// Decode a single camera frame with ZXing on a worker. Most frames contain no
// readable code, so a decode failure is an ordinary empty result.
export default function decodeFrame({width, height}, [frame]) {
  const type = name => Java.type(name);
  let source, binarizer, bitmap, reader, result;
  try {
    source = type('com/google/zxing/PlanarYUVLuminanceSource').constructor('([BIIIIIIZ)V')
      (frame, width, height, 0, 0, width, height, false);
    binarizer = type('com/google/zxing/common/HybridBinarizer').constructor('(Lcom/google/zxing/LuminanceSource;)V')(source);
    bitmap = type('com/google/zxing/BinaryBitmap').constructor('(Lcom/google/zxing/Binarizer;)V')(binarizer);
    reader = type('com/google/zxing/qrcode/QRCodeReader').constructor('()V')();
    result = type('com/google/zxing/qrcode/QRCodeReader').method('decode', '(Lcom/google/zxing/BinaryBitmap;)Lcom/google/zxing/Result;')(reader, bitmap);
    return type('com/google/zxing/Result').method('getText', '()Ljava/lang/String;')(result);
  } catch (error) {
    if (/com\.google\.zxing\.(NotFoundException|ChecksumException|FormatException)/.test(String(error))) return null;
    throw error;
  }
  finally {
    if (result) Java.release(result); if (reader) Java.release(reader); if (bitmap) Java.release(bitmap);
    if (binarizer) Java.release(binarizer); if (source) Java.release(source);
  }
}
