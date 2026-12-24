// CoreGraphics and UIKit drawing for shared BasicWindow applications.
// UIKit supplies the current drawing context; app draw methods remain shared.
export function createDrawing(app, ui) {
    const cg = ui.framework('CoreGraphics');
    const string = value => ui.string(String(value));
    const pointType = ['f64', 'f64'];
    const point = (x, y) => Native.struct(pointType, new Float64Array([x, y]).buffer);
    const rectangle = (x, y, w, h) => ui.rectangle(x, y, w, h);
    const fonts = ui.klass('UIFont');
    const colors = ui.klass('UIColor');
    const attributes = ui.create('NSMutableDictionary');
    const attributesPointer = attributes.handle;
    const measureText = ui.runtime.objc_msgSend.returns(pointType);
    const paintText = ui.runtime.void.objc_msgSend;
    const sizeSelector = ui.selector('sizeWithAttributes:');
    const drawSelector = ui.selector('drawAtPoint:withAttributes:');
    let context;
    function color(hex, alpha = 1.0) {
      const channels = app.rgba(hex, alpha);
      cg.void.CGContextSetRGBFillColor(context, ...channels);
      cg.void.CGContextSetRGBStrokeColor(context, ...channels);
    }
    return {
      begin(target, w, h, x, y, scale) {
        context = target;
        cg.void.CGContextSaveGState(context);
        cg.void.CGContextClearRect(context, rectangle(0, 0, w, h));
        cg.void.CGContextTranslateCTM(context, x, y);
        cg.void.CGContextScaleCTM(context, scale, scale);
        cg.void.CGContextSetLineCap(context, 1);
      },
      end() {
        cg.void.CGContextRestoreGState(context);
      },
      color,
      circle(x, y, radius) {
        cg.void.CGContextBeginPath(context);
        cg.void.CGContextAddArc(context, x, y, radius, 0.0, 2 * Math.PI, 0);
      },
      rectangle(x, y, w, h) {
        cg.void.CGContextBeginPath(context);
        cg.void.CGContextAddRect(context, rectangle(x, y, w, h));
      },
      clip() { cg.void.CGContextClip(context); },
      fill() { cg.void.CGContextFillPath(context); },
      stroke(lineWidth) {
        cg.void.CGContextSetLineWidth(context, lineWidth);
        cg.void.CGContextStrokePath(context);
      },
      gradient(x0, y0, x1, y1, radius, inner, outer) {
        const path = cg.ptr.CGContextCopyPath(context);
        const space = cg.ptr.CGColorSpaceCreateDeviceRGB();
        const pattern = cg.ptr.CGGradientCreateWithColorComponents(space,
          new Float64Array([...app.rgba(inner), ...app.rgba(outer)]).buffer,
          new Float64Array([0, 1]).buffer, 2n);
        cg.void.CGContextSaveGState(context);
        try {
          cg.void.CGContextClip(context);
          cg.void.CGContextDrawRadialGradient(context, pattern,
            point(x0, y0), 0.0, point(x1, y1), radius, 3);
        } finally {
          cg.void.CGContextRestoreGState(context);
          cg.void.CGContextAddPath(context, path);
          cg.void.CGPathRelease(path);
          cg.void.CGGradientRelease(pattern);
          cg.void.CGColorSpaceRelease(space);
        }
      },
      line(x1, y1, x2, y2, lineWidth, hex, alpha = 1.0) {
        cg.void.CGContextBeginPath(context);
        color(hex, alpha);
        cg.void.CGContextSetLineWidth(context, lineWidth);
        cg.void.CGContextMoveToPoint(context, x1, y1);
        cg.void.CGContextAddLineToPoint(context, x2, y2);
        cg.void.CGContextStrokePath(context);
      },
      text(value, x, y, size, hex = '282318', bold = true, center = true, alpha = 1.0) {
        const font = fonts.ptr['fontWithName:size:'](string(bold ? 'Helvetica-Bold' : 'Helvetica'), size);
        attributes.void['setObject:forKey:'](font, ui.constant('NSFontAttributeName'));
        attributes.void['setObject:forKey:'](
          colors.ptr['colorWithRed:green:blue:alpha:'](...app.rgba(hex, alpha)), ui.constant('NSForegroundColorAttributeName'));
        const text = string(value);
        const sizeBuffer = measureText(text, sizeSelector, attributesPointer);
        const offset = center ? new Float64Array(sizeBuffer)[0] / 2 : 0;
        const baseline = ui.object(font).f64.ascender();
        paintText(text, drawSelector, point(x - offset, y - baseline), attributesPointer);
        return new Float64Array(sizeBuffer)[0];
      },
      close() { context = null; },
    };
}
