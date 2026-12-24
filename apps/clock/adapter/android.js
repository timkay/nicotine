import {Java} from '../../../js/jni/java.js';
import {AndroidBasicAdapter} from '../../../js/nicotine/android/basic.js';

export class Adapter extends AndroidBasicAdapter {
  preferences = {};

  createDrawing() {
    const drawing = super.createDrawing();
    const Paint = Java.type('android/graphics/Paint');
    const Canvas = Java.type('android/graphics/Canvas');
    const Gradient = Java.type('android/graphics/RadialGradient');
    const Color = Java.type('android/graphics/Color');
    const paint = Paint.constructor('(I)V')(1);
    const tile = Java.type('android/graphics/Shader$TileMode').staticField('CLAMP', 'Landroid/graphics/Shader$TileMode;')();
    const sdk = Java.type('android/os/Build$VERSION').staticField('SDK_INT', 'I')();
    let canvas, circle;
    const begin = drawing.begin, drawCircle = drawing.circle, close = drawing.close;
    drawing.begin = (target, ...args) => { canvas = target; begin(target, ...args); };
    drawing.circle = (...geometry) => { circle = geometry; drawCircle(...geometry); };
    drawing.gradient = (x0, y0, x1, y1, radius, inner, outer) => {
      const colors = [inner, outer].map(hex => (0xff000000 | parseInt(hex, 16)));
      let shader;
      if (sdk >= 31) {
        const packed = Java.array('[J', colors.map(color => Color.staticMethod('pack', '(I)J')(color)));
        try {
          shader = Gradient.constructor('(FFFFFF[J[FLandroid/graphics/Shader$TileMode;)V')(
            x0, y0, 0, x1, y1, radius, packed, null, tile);
        } finally { Java.release(packed); }
      } else {
        // Before API 31 Android supports a single-center radial gradient only.
        shader = Gradient.constructor('(FFFIILandroid/graphics/Shader$TileMode;)V')(
          x0, y0, radius, ...colors, tile);
      }
      try {
        const previous = Paint.method('setShader', '(Landroid/graphics/Shader;)Landroid/graphics/Shader;')(paint, shader);
        if (previous) Java.release(previous);
        Canvas.method('drawCircle', '(FFFLandroid/graphics/Paint;)V')(canvas, ...circle, paint);
      } finally {
        const previous = Paint.method('setShader', '(Landroid/graphics/Shader;)Landroid/graphics/Shader;')(paint, null);
        if (previous) Java.release(previous);
        Java.release(shader);
      }
    };
    drawing.close = () => { close(); Java.release(paint); Java.release(tile); };
    return drawing;
  }
}
