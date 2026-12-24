// Native drawing operations; all calls use Nicotine’s installed thunks.
export function createDrawing(app) {
    app.check(Native.pointerSize === 8, 'Cocoa requires a 64-bit runtime');
    app.check(native.u8.NSApplicationLoad(), 'AppKit initialization');
    const cg = Native.library('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics');
    const objcClass = (name) => Native.objc(native.ptr.objc_getClass(name));
    const strings = objcClass('NSString');
    const string = (value) => strings.ptr['stringWithUTF8String:'](value);
    const pointType = ['f64', 'f64'];
    const rectangleType = [pointType, pointType];
    const point = (x, y) => Native.struct(pointType, new Float64Array([x, y]).buffer);
    const rectangle = (x, y, w, h) => Native.struct(rectangleType, new Float64Array([x, y, w, h]).buffer);
    const graphics = objcClass('NSGraphicsContext');
    const fonts = objcClass('NSFont');
    const colors = objcClass('NSColor');
    const dictionaries = objcClass('NSMutableDictionary');
    const layout = Native.objc(Native.objc(objcClass('NSLayoutManager').ptr.alloc()).ptr.init());
    const attributesPointer = Native.objc(dictionaries.ptr.alloc()).ptr.init();
    const attributes = Native.objc(attributesPointer);
    // NSString receivers change each frame. These two message thunks accept
    // the receiver as an argument and are installed once, not once per label.
    const measureText = Native.library('/usr/lib/libobjc.A.dylib').objc_msgSend.returns(pointType);
    const paintText = Native.library('/usr/lib/libobjc.A.dylib').void.objc_msgSend;
    const sizeSelector = native.ptr.sel_registerName('sizeWithAttributes:');
    const drawSelector = native.ptr.sel_registerName('drawAtPoint:withAttributes:');
    let context;
    function color(hex, alpha = 1.0) {
      const channels = app.rgba(hex, alpha);
      cg.void.CGContextSetRGBFillColor(context, ...channels);
      cg.void.CGContextSetRGBStrokeColor(context, ...channels);
    }
    return {
      cocoa: {objcClass, string, pointType, rectangleType, rectangle},
      begin(target, w, h, x, y, scale) {
        context = target;
        graphics.void.saveGraphicsState();
        graphics.void['setCurrentContext:'](
          graphics.ptr['graphicsContextWithCGContext:flipped:'](context, Native.u8(1)));
        cg.void.CGContextSaveGState(context);
        cg.void.CGContextClearRect(context, rectangle(0, 0, w, h));
        cg.void.CGContextTranslateCTM(context, x, y);
        cg.void.CGContextScaleCTM(context, scale, scale);
        cg.void.CGContextSetLineCap(context, 1);
      },
      end() {
        cg.void.CGContextRestoreGState(context);
        graphics.void.restoreGraphicsState();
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
        attributes.void['setObject:forKey:'](font, string('NSFont'));
        attributes.void['setObject:forKey:'](
          colors.ptr['colorWithSRGBRed:green:blue:alpha:'](...app.rgba(hex, alpha)), string('NSColor'));
        const text = string(value);
        const sizeBuffer = measureText(text, sizeSelector, attributesPointer);
        const offset = center ? new Float64Array(sizeBuffer)[0] / 2 : 0;
        const baseline = layout.f64['defaultBaselineOffsetForFont:'](font);
        paintText(text, drawSelector, point(x - offset, y - baseline), attributesPointer);
        return new Float64Array(sizeBuffer)[0];
      },
      render(path, w, h) {
        const pool = native.ptr.objc_autoreleasePoolPush();
        const imageIO = Native.library('/System/Library/Frameworks/ImageIO.framework/ImageIO');
        const space = cg.ptr.CGColorSpaceCreateDeviceRGB();
        const target = cg.ptr.CGBitmapContextCreate(null, BigInt(w), BigInt(h), 8n, 0n, space, 1);
        app.check(!Native.isNull(target), 'Bitmap context');
        let image = null, destination = null;
        try {
          cg.void.CGContextTranslateCTM(target, 0.0, h * 1.0);
          cg.void.CGContextScaleCTM(target, 1.0, -1.0);
          app.draw(target, w, h);
          image = cg.ptr.CGBitmapContextCreateImage(target);
          const url = objcClass('NSURL').ptr['fileURLWithPath:'](string(path));
          destination = imageIO.ptr.CGImageDestinationCreateWithURL(url, string('public.png'), 1n, null);
          app.check(!Native.isNull(destination), 'PNG destination');
          imageIO.void.CGImageDestinationAddImage(destination, image, null);
          app.check(imageIO.u8.CGImageDestinationFinalize(destination), 'PNG write');
        } finally {
          if (!Native.isNull(destination)) native.void.CFRelease(destination);
          if (!Native.isNull(image)) cg.void.CGImageRelease(image);
          cg.void.CGContextRelease(target);
          cg.void.CGColorSpaceRelease(space);
          native.void.objc_autoreleasePoolPop(pool);
        }
      },
      close() {
        attributes.void.release();
        layout.void.release();
      },
    };
  }
