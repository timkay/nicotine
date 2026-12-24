import { Java } from '../../jni/java.js';

const Canvas = Java.type('android/graphics/Canvas');
const Paint = Java.type('android/graphics/Paint');
const Path = Java.type('android/graphics/Path');
const Style = Java.type('android/graphics/Paint$Style');
const Direction = Java.type('android/graphics/Path$Direction');
const Typeface = Java.type('android/graphics/Typeface');

export function createDrawing() {
  const paint = Paint.constructor('(I)V')(1);
  const path = Path.constructor('()V')();
  const fillStyle = Style.staticField('FILL', 'Landroid/graphics/Paint$Style;')();
  const strokeStyle = Style.staticField('STROKE', 'Landroid/graphics/Paint$Style;')();
  const clockwise = Direction.staticField('CW', 'Landroid/graphics/Path$Direction;')();
  const normal = Typeface.staticField('DEFAULT', 'Landroid/graphics/Typeface;')();
  const boldface = Typeface.staticField('DEFAULT_BOLD', 'Landroid/graphics/Typeface;')();
  let canvas;
  const setStyle = style => Paint.method('setStyle', '(Landroid/graphics/Paint$Style;)V')(paint, style);
  function color(hex, alpha = 1) {
    const value = (Math.round(alpha * 255) << 24) | parseInt(hex.replace(/^#/, ''), 16);
    Paint.method('setColor', '(I)V')(paint, value);
  }
  function text(value, x, y, size, hex = '282318', bold = true, center = true) {
    value = String(value);
    setStyle(fillStyle); color(hex);
    Paint.method('setTextSize', '(F)V')(paint, size);
    const previous = Paint.method('setTypeface', '(Landroid/graphics/Typeface;)Landroid/graphics/Typeface;')(paint, bold ? boldface : normal);
    if (previous) Java.release(previous);
    const width = Paint.method('measureText', '(Ljava/lang/String;)F')(paint, value);
    Canvas.method('drawText', '(Ljava/lang/String;FFLandroid/graphics/Paint;)V')(canvas, value, center ? x - width / 2 : x, y, paint);
    return width;
  }
  return {
    begin(target, width, height, x, y, scale) {
      canvas = target;
      Canvas.method('drawColor', '(I)V')(canvas, 0xff17202b | 0);
      Canvas.method('save', '()I')(canvas);
      Canvas.method('translate', '(FF)V')(canvas, x, y);
      Canvas.method('scale', '(FF)V')(canvas, scale, scale);
    },
    end() { Canvas.method('restore', '()V')(canvas); },
    color, text,
    circle(x, y, radius) {
      Path.method('reset', '()V')(path);
      Path.method('addCircle', '(FFFLandroid/graphics/Path$Direction;)V')(path, x, y, radius, clockwise);
    },
    rectangle(x, y, width, height) {
      Path.method('reset', '()V')(path);
      Path.method('addRect', '(FFFFLandroid/graphics/Path$Direction;)V')(path, x, y, x + width, y + height, clockwise);
    },
    clip() { Canvas.method('clipPath', '(Landroid/graphics/Path;)Z')(canvas, path); },
    fill() {
      setStyle(fillStyle);
      Canvas.method('drawPath', '(Landroid/graphics/Path;Landroid/graphics/Paint;)V')(canvas, path, paint);
    },
    stroke(width) {
      setStyle(strokeStyle);
      Paint.method('setStrokeWidth', '(F)V')(paint, width);
      Canvas.method('drawPath', '(Landroid/graphics/Path;Landroid/graphics/Paint;)V')(canvas, path, paint);
    },
    line(x1, y1, x2, y2, width, hex, alpha = 1) {
      color(hex, alpha); setStyle(strokeStyle);
      Paint.method('setStrokeWidth', '(F)V')(paint, width);
      Canvas.method('drawLine', '(FFFFLandroid/graphics/Paint;)V')(canvas, x1, y1, x2, y2, paint);
    },
    close() { for (const reference of [paint, path, fillStyle, strokeStyle, clockwise, normal, boldface]) Java.release(reference); },
  };
}
