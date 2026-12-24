// Native menu state remains available to accessibility tools. Monochrome
// state bitmaps also make the unchecked state visible, independent of fonts.
export function menuCheckboxes() {
  const user = Native.library('user32.dll'), gdi = Native.library('gdi32.dll');
  const width = user.GetSystemMetrics(71), height = user.GetSystemMetrics(72);
  const stride = Math.ceil(width / 16) * 2;
  const images = [];
  try {
    for (const checked of [false, true]) {
      const bits = new Uint8Array(stride * height); bits.fill(255);
      const side = Math.max(5, Math.min(width, height) - 4);
      const left = Math.floor((width - side) / 2), top = Math.floor((height - side) / 2);
      const pixel = (x, y) => { bits[y * stride + Math.floor(x / 8)] &= ~(128 >> (x % 8)); };
      for (let n = 0; n < side; n++) {
        pixel(left + n, top); pixel(left + n, top + side - 1);
        pixel(left, top + n); pixel(left + side - 1, top + n);
      }
      function line(x1, y1, x2, y2) {
        const steps = Math.max(1, Math.abs(x2 - x1), Math.abs(y2 - y1));
        for (let step = 0; step <= steps; step++) {
          pixel(left + Math.round(x1 + (x2 - x1) * step / steps),
            top + Math.round(y1 + (y2 - y1) * step / steps));
        }
      }
      if (checked) {
        const knee = Math.max(2, Math.floor(side * 0.4));
        line(2, Math.floor(side / 2), knee, side - 3);
        line(knee, side - 3, side - 3, 2);
      }
      const bitmap = gdi.ptr.CreateBitmap(width, height, 1, 1, bits.buffer);
      if (Native.isNull(bitmap)) throw new Error('Cannot create menu checkbox');
      images.push(bitmap);
    }
  } catch (error) {
    for (const bitmap of images) gdi.DeleteObject(bitmap);
    throw error;
  }
  return {
    markUpdate(menu, id) {
      if (!images[2]) {
        const pixels = new Uint32Array(width * height);
        const radius = Math.min(width, height) / 5;
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            if (Math.hypot(x - width / 2, y - height / 2) <= radius) pixels[y * width + x] = 0xffd88a00;
          }
        }
        const dot = gdi.ptr.CreateBitmap(width, height, 1, 32, pixels.buffer);
        if (Native.isNull(dot)) return;
        images.push(dot);
      }
      user.SetMenuItemBitmaps(menu, id, 0, images[2], images[2]);
    },
    attach(menu, id) {
      if (!user.SetMenuItemBitmaps(menu, id, 0, images[0], images[1]))
        throw new Error('Cannot set menu checkbox');
    },
    dispose() { for (const bitmap of images.splice(0)) gdi.DeleteObject(bitmap); },
  };
}
