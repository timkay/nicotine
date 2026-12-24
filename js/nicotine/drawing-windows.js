// Native drawing operations; all calls use Nicotine’s installed thunks.
export function createDrawing(app) {
    app.check(Native.pointerSize === 8, 'Win32 requires a 64-bit runtime');
    const gdip = Native.library('gdiplus.dll');
    const gdi = Native.library('gdi32.dll');
    const output = new BigUint64Array(1);
    function handle(status) {
      app.check(status === 0, `GDI+ status ${status}`);
      return output[0];
    }
    function wide(value) {
      const words = new Uint16Array(value.length + 1);
      for (let i = 0; i < value.length; i++) words[i] = value.charCodeAt(i);
      return words.buffer;
    }
    function argb(hex, alpha = 1.0) {
      // Signed int32 supplies the same ARGB bits as the unsigned declaration.
      return (Math.round(alpha * 255) << 24) | parseInt(hex.replace('#', ''), 16);
    }
    // GdiplusStartupInput on Win64: version, padding, callback, two BOOLs.
    const startup = new ArrayBuffer(24);
    new DataView(startup).setUint32(0, 1, true);
    const token = handle(gdip.GdiplusStartup(output.buffer, startup, null));
    const path = handle(gdip.GdipCreatePath(0, output.buffer));
    const brush = handle(gdip.GdipCreateSolidFill(argb('000000'), output.buffer));
    const pen = handle(gdip.GdipCreatePen1(argb('000000'), Native.f32(1.0), 0, output.buffer));
    let fontStatus = gdip.GdipCreateFontFamilyFromName(wide('Arial'), null, output.buffer);
    if (fontStatus === 14) fontStatus = gdip.GdipGetGenericFontFamilySansSerif(output.buffer);
    const family = handle(fontStatus);
    const format = handle(gdip.GdipStringFormatGetGenericTypographic(output.buffer));
    gdip.GdipSetPenStartCap(pen, 2); // LineCapRound
    gdip.GdipSetPenEndCap(pen, 2);
    let context;
    function color(hex, alpha = 1.0) {
      const value = argb(hex, alpha);
      gdip.GdipSetSolidFillColor(brush, value);
      gdip.GdipSetPenColor(pen, value);
    }
    function paint(target, w, h) {
      try {
        app.draw(target, w, h);
      } finally {
        gdip.GdipDeleteGraphics(target);
      }
    }
    return {
      wide,
      begin(target, w, h, x, y, scale) {
        context = target;
        gdip.GdipGraphicsClear(context, 0);
        gdip.GdipSetPageUnit(context, 2); // UnitPixel
        gdip.GdipSetSmoothingMode(context, 4); // AntiAlias
        gdip.GdipSetTextRenderingHint(context, 4); // AntiAlias
        gdip.GdipTranslateWorldTransform(context, Native.f32(x), Native.f32(y), 0);
        gdip.GdipScaleWorldTransform(context, Native.f32(scale), Native.f32(scale), 0);
      },
      end() {},
      color,
      circle(x, y, radius) {
        gdip.GdipResetPath(path);
        gdip.GdipAddPathEllipse(path, Native.f32(x - radius), Native.f32(y - radius),
          Native.f32(2 * radius), Native.f32(2 * radius));
      },
      rectangle(x, y, w, h) {
        gdip.GdipResetPath(path);
        gdip.GdipAddPathRectangle(path, Native.f32(x), Native.f32(y), Native.f32(w), Native.f32(h));
      },
      clip() { gdip.GdipSetClipPath(context, path, 1); }, // CombineModeIntersect
      fill() { gdip.GdipFillPath(context, brush, path); },
      stroke(lineWidth) {
        gdip.GdipSetPenWidth(pen, Native.f32(lineWidth));
        gdip.GdipDrawPath(context, pen, path);
      },
      gradient(x0, y0, x1, y1, radius, inner, outer) {
        const boundary = handle(gdip.GdipCreatePath(0, output.buffer));
        gdip.GdipAddPathEllipse(boundary, Native.f32(x1 - radius), Native.f32(y1 - radius),
          Native.f32(2 * radius), Native.f32(2 * radius));
        const pattern = handle(gdip.GdipCreatePathGradientFromPath(boundary, output.buffer));
        try {
          gdip.GdipSetPathGradientCenterPoint(pattern, new Float32Array([x0, y0]).buffer);
          gdip.GdipSetPathGradientCenterColor(pattern, argb(inner));
          gdip.GdipSetPathGradientSurroundColorsWithCount(pattern,
            new Int32Array([argb(outer)]).buffer, new Int32Array([1]).buffer);
          gdip.GdipFillPath(context, pattern, path);
        } finally {
          gdip.GdipDeleteBrush(pattern);
          gdip.GdipDeletePath(boundary);
        }
      },
      line(x1, y1, x2, y2, lineWidth, hex, alpha = 1.0) {
        color(hex, alpha);
        gdip.GdipSetPenWidth(pen, Native.f32(lineWidth));
        gdip.GdipDrawLine(context, pen, Native.f32(x1), Native.f32(y1), Native.f32(x2), Native.f32(y2));
      },
      text(value, x, y, size, hex = '282318', bold = true, center = true, alpha = 1.0) {
        const style = bold ? 1 : 0;
        const font = handle(gdip.GdipCreateFont(family, Native.f32(size), style, 2, output.buffer));
        try {
          color(hex, alpha);
          const ascent = new Uint16Array(1), em = new Uint16Array(1);
          gdip.GdipGetCellAscent(family, style, ascent.buffer);
          gdip.GdipGetEmHeight(family, style, em.buffer);
          const text = wide(value), bounds = new Float32Array(4), layout = new Float32Array(4);
          gdip.GdipMeasureString(context, text, value.length, font, layout.buffer, format,
            bounds.buffer, null, null);
          layout[0] = x - (center ? bounds[0] + bounds[2] / 2 : 0);
          layout[1] = y - size * ascent[0] / em[0];
          gdip.GdipDrawString(context, text, value.length, font, layout.buffer, format, brush);
          return bounds[2];
        } finally {
          gdip.GdipDeleteFont(font);
        }
      },
      paint(device, w, h) {
        if (w <= 0 || h <= 0) return;
        // Draw the entire frame offscreen: clearing the visible HDC exposes
        // an unfinished clock on every tick. Copy only the completed frame.
        const memory = gdi.ptr.CreateCompatibleDC(device);
        app.check(!Native.isNull(memory), 'CreateCompatibleDC');
        let bitmap = null, previous = null;
        try {
          bitmap = gdi.ptr.CreateCompatibleBitmap(device, w, h);
          app.check(!Native.isNull(bitmap), 'CreateCompatibleBitmap');
          previous = gdi.ptr.SelectObject(memory, bitmap);
          app.check(!Native.isNull(previous), 'SelectObject bitmap');
          paint(handle(gdip.GdipCreateFromHDC(memory, output.buffer)), w, h);
          app.check(gdi.BitBlt(device, 0, 0, w, h, memory, 0, 0, 0x00cc0020), 'BitBlt'); // SRCCOPY
        } finally {
          if (previous && !Native.isNull(previous)) gdi.ptr.SelectObject(memory, previous);
          if (bitmap && !Native.isNull(bitmap)) gdi.DeleteObject(bitmap);
          gdi.DeleteDC(memory);
        }
      },
      render(file, w, h) {
        // PixelFormat32bppPARGB; Windows' built-in PNG encoder CLSID.
        const bitmap = handle(gdip.GdipCreateBitmapFromScan0(w, h, 0, 0x000e200b, null, output.buffer));
        const pngEncoder = new Uint8Array([
          0x06, 0xf4, 0x7c, 0x55, 0x04, 0x1a, 0xd3, 0x11,
          0x9a, 0x73, 0x00, 0x00, 0xf8, 0x1e, 0xf3, 0x2e,
        ]).buffer;
        try {
          paint(handle(gdip.GdipGetImageGraphicsContext(bitmap, output.buffer)), w, h);
          app.check(gdip.GdipSaveImageToFile(bitmap, wide(file), pngEncoder, null) === 0, 'PNG write');
        } finally {
          gdip.GdipDisposeImage(bitmap);
        }
      },
      close() {
        gdip.GdipDeleteStringFormat(format);
        gdip.GdipDeleteFontFamily(family);
        gdip.GdipDeletePen(pen);
        gdip.GdipDeleteBrush(brush);
        gdip.GdipDeletePath(path);
        gdip.void.GdiplusShutdown(token);
      },
    };
  }
