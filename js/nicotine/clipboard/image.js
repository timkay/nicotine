// Shared native/browser image representation. Preserve compressed image files
// when available; raw pixels remain tightly packed RGBA for RDP bitmaps.
(() => {
  const MAX_BYTES = 32 * 1024 * 1024, MAX_DIMENSION = 8192;
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  function size(width, height) {
    return Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0 &&
      width <= MAX_DIMENSION && height <= MAX_DIMENSION && width * height * 4 <= MAX_BYTES;
  }
  function encode(bytes) {
    const chunks = [];
    for (let start = 0; start < bytes.length; start += 12288) {
      let chunk = '';
      for (let index = start; index < Math.min(start + 12288, bytes.length); index += 3) {
        const remaining = bytes.length - index;
        const value = (bytes[index] << 16) | ((bytes[index + 1] || 0) << 8) | (bytes[index + 2] || 0);
        chunk += alphabet[value >>> 18] + alphabet[(value >>> 12) & 63] +
          (remaining > 1 ? alphabet[(value >>> 6) & 63] : '=') + (remaining > 2 ? alphabet[value & 63] : '=');
      }
      chunks.push(chunk);
    }
    return chunks.join('');
  }
  function encodedLengthMatches(text, length) {
    if (text.length !== Math.ceil(length / 3) * 4) return false;
    const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
    return text.length / 4 * 3 - padding === length;
  }
  function valid(image) {
    const length = image?.format ? image.byteLength : image?.width * image?.height * 4;
    return image?.type === 'image' && size(image.width, image.height) && typeof image.pixels === 'string' &&
      (!image.format || ['png', 'jpeg', 'tiff'].includes(image.format)) &&
      Number.isInteger(length) && length > 0 && length <= MAX_BYTES &&
      encodedLengthMatches(image.pixels, length) &&
      /^[A-Za-z0-9+/]*={0,2}$/.test(image.pixels);
  }
  function decode(image) {
    if (!valid(image)) throw Error('Invalid clipboard image');
    const bytes = new Uint8Array(image.format ? image.byteLength : image.width * image.height * 4), text = image.pixels;
    let offset = 0;
    for (let index = 0; index < text.length; index += 4) {
      const value = (alphabet.indexOf(text[index]) << 18) | (alphabet.indexOf(text[index + 1]) << 12) |
        (Math.max(0, alphabet.indexOf(text[index + 2])) << 6) | Math.max(0, alphabet.indexOf(text[index + 3]));
      bytes[offset++] = value >>> 16;
      if (offset < bytes.length) bytes[offset++] = value >>> 8;
      if (offset < bytes.length) bytes[offset++] = value;
    }
    return bytes;
  }
  function image(width, height, bytes) {
    if (!size(width, height) || bytes.length !== width * height * 4) throw Error('Clipboard image exceeds limit');
    return {type:'image', width, height, pixels:encode(bytes)};
  }
  function dib(value) {
    if (value.format) throw Error('Decode compressed clipboard image before making a bitmap');
    const pixels = decode(value), bytes = new Uint8Array(40 + pixels.length), view = new DataView(bytes.buffer);
    view.setUint32(0, 40, true); view.setInt32(4, value.width, true); view.setInt32(8, value.height, true);
    view.setUint16(12, 1, true); view.setUint16(14, 32, true); view.setUint32(20, pixels.length, true);
    for (let y = 0; y < value.height; y++) for (let x = 0; x < value.width; x++) {
      const source = (y * value.width + x) * 4, target = 40 + ((value.height - 1 - y) * value.width + x) * 4;
      bytes[target] = pixels[source + 2]; bytes[target + 1] = pixels[source + 1];
      bytes[target + 2] = pixels[source]; // BI_RGB's fourth byte is reserved, not alpha.
    }
    return bytes;
  }
  function fromDib(bytes) {
    if (bytes.length < 40 || bytes.length > MAX_BYTES + 124) throw Error('Invalid clipboard bitmap');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const header = view.getUint32(0, true), width = view.getInt32(4, true), signedHeight = view.getInt32(8, true);
    const height = Math.abs(signedHeight), bits = view.getUint16(14, true), compression = view.getUint32(16, true);
    if (![40, 108, 124].includes(header) || !size(width, height) || view.getUint16(12, true) !== 1 ||
        ![24, 32].includes(bits) || ![0, 3, 6].includes(compression) || view.getUint32(32, true) !== 0 ||
        header > bytes.length) throw Error('Unsupported clipboard bitmap');
    let offset = header, alpha = false;
    if (compression) {
      const maskBytes = compression === 6 ? 16 : 12;
      if (bits !== 32 || bytes.length < 40 + maskBytes) throw Error('Unsupported clipboard bitmap masks');
      if (view.getUint32(40, true) !== 0x00ff0000 || view.getUint32(44, true) !== 0x0000ff00 ||
          view.getUint32(48, true) !== 0x000000ff) throw Error('Unsupported clipboard bitmap masks');
      if (header > 40 || compression === 6) {
        const mask = view.getUint32(52, true);
        if (mask && mask !== 0xff000000) throw Error('Unsupported clipboard alpha mask');
        alpha = mask !== 0;
      }
      if (header === 40) offset += maskBytes;
    }
    // Embedded color profiles require color management, not a raw pixel copy.
    if (header === 124 && view.getUint32(116, true)) throw Error('Unsupported clipboard color profile');
    const stride = Math.ceil(width * bits / 32) * 4;
    if (offset + stride * height > bytes.length) throw Error('Truncated clipboard bitmap');
    const pixels = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const source = offset + (signedHeight > 0 ? height - 1 - y : y) * stride + x * bits / 8;
      const target = (y * width + x) * 4;
      pixels[target] = bytes[source + 2]; pixels[target + 1] = bytes[source + 1];
      pixels[target + 2] = bytes[source]; pixels[target + 3] = alpha ? bytes[source + 3] : 255;
    }
    return image(width, height, pixels);
  }
  globalThis.NicotineClipboardImage = {MAX_BYTES, size, valid, decode, encode, image, dib, fromDib};
})();
