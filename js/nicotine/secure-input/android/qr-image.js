import {Java} from '../../../jni/java.js';

// Decode locally using the installed Android graphics APIs and the bundled,
// unmodified ZXing library. The worker receives the selected URI directly.
export default function decodeImage(_input, [context, uri]) {
  const type = name => Java.type(name);
  const resolver = type('android/content/Context').method('getContentResolver', '()Landroid/content/ContentResolver;')(context);
  let stream, bitmap, pixels, source, binarizer, binary, reader, result;
  try {
    stream = type('android/content/ContentResolver').method('openInputStream', '(Landroid/net/Uri;)Ljava/io/InputStream;')(resolver, uri);
    if (!stream) throw Error('No image input');
    bitmap = type('android/graphics/BitmapFactory').staticMethod('decodeStream', '(Ljava/io/InputStream;)Landroid/graphics/Bitmap;')(stream);
    if (!bitmap) throw Error('Image could not be read');
    const bitmapType = type('android/graphics/Bitmap');
    const width = bitmapType.method('getWidth', '()I')(bitmap), height = bitmapType.method('getHeight', '()I')(bitmap);
    if (width * height > 40000000) throw Error('Image is too large');
    const integerClass = type('java/lang/Integer').staticField('TYPE', 'Ljava/lang/Class;')();
    try { pixels = type('java/lang/reflect/Array').staticMethod('newInstance', '(Ljava/lang/Class;I)Ljava/lang/Object;')(integerClass, width * height); }
    finally { Java.release(integerClass); }
    bitmapType.method('getPixels', '([IIIIIII)V')(bitmap, pixels, 0, width, 0, 0, width, height);
    source = type('com/google/zxing/RGBLuminanceSource').constructor('(II[I)V')(width, height, pixels);
    binarizer = type('com/google/zxing/common/HybridBinarizer').constructor('(Lcom/google/zxing/LuminanceSource;)V')(source);
    binary = type('com/google/zxing/BinaryBitmap').constructor('(Lcom/google/zxing/Binarizer;)V')(binarizer);
    reader = type('com/google/zxing/qrcode/QRCodeReader').constructor('()V')();
    result = type('com/google/zxing/qrcode/QRCodeReader').method('decode', '(Lcom/google/zxing/BinaryBitmap;)Lcom/google/zxing/Result;')(reader, binary);
    const value = type('com/google/zxing/Result').method('getText', '()Ljava/lang/String;')(result);
    return value;
  } finally {
    if (result) Java.release(result); if (reader) Java.release(reader); if (binary) Java.release(binary);
    if (binarizer) Java.release(binarizer); if (source) Java.release(source); if (pixels) Java.release(pixels);
    if (bitmap) { type('android/graphics/Bitmap').method('recycle', '()V')(bitmap); Java.release(bitmap); }
    if (stream) { try { type('java/io/InputStream').method('close', '()V')(stream); } finally { Java.release(stream); } }
    Java.release(resolver);
  }
}
