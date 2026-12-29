import {addPixels, readQR} from './qr-reader.js';
import {Java} from '../../../jni/java.js';

export default function decodeImage(_input, [context, uri]) {
  const type = name => Java.type(name);
  const resolver = type('android/content/Context').method('getContentResolver', '()Landroid/content/ContentResolver;')(context);
  let stream, bitmap, pixels;
  try {
    stream = type('android/content/ContentResolver').method('openInputStream', '(Landroid/net/Uri;)Ljava/io/InputStream;')(resolver, uri);
    if (!stream) throw Error('No image input');
    bitmap = type('android/graphics/BitmapFactory').staticMethod('decodeStream', '(Ljava/io/InputStream;)Landroid/graphics/Bitmap;')(stream);
    if (!bitmap) throw Error('Image could not be read');
    const bitmapType = type('android/graphics/Bitmap');
    const width = bitmapType.method('getWidth', '()I')(bitmap), height = bitmapType.method('getHeight', '()I')(bitmap);
    if (width * height > 40000000) throw Error('Image is too large');
    // A full photo expanded to a JavaScript array of integers is expensive.
    const plane = new Uint8Array(width * height);
    const rows = Math.min(height, Math.max(1, Math.floor(65536 / width)));
    const integerClass = type('java/lang/Integer').staticField('TYPE', 'Ljava/lang/Class;')();
    try { pixels = type('java/lang/reflect/Array').staticMethod('newInstance', '(Ljava/lang/Class;I)Ljava/lang/Object;')(integerClass, width * rows); }
    finally { Java.release(integerClass); }
    const getPixels = bitmapType.method('getPixels', '([IIIIIII)V');
    for (let y = 0; y < height; y += rows) {
      const count = Math.min(rows, height - y);
      getPixels(bitmap, pixels, 0, width, 0, y, width, count);
      addPixels(plane, width * y, Java.elements('[I', pixels), count * width);
    }
    return readQR(width, height, plane);
  } finally {
    if (pixels) Java.release(pixels);
    if (bitmap) { type('android/graphics/Bitmap').method('recycle', '()V')(bitmap); Java.release(bitmap); }
    if (stream) { try { type('java/io/InputStream').method('close', '()V')(stream); } finally { Java.release(stream); } }
    Java.release(resolver);
  }
}
