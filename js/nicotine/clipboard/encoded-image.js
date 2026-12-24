// Read dimensions before handing compressed clipboard data to an OS decoder.
// No image codec is bundled: GTK, ImageIO, GDI+ and the WebView decode pixels.
(() => {
  const helper = globalThis.NicotineClipboardImage;
  function dimensions(format, bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (format === 'png') {
      if (bytes.length < 33 || ![137,80,78,71,13,10,26,10].every((byte,index) => bytes[index] === byte) ||
          view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) throw Error('Invalid clipboard PNG');
      return [view.getUint32(16), view.getUint32(20)];
    }
    if (format === 'tiff') {
      const little = bytes[0] === 73 && bytes[1] === 73;
      if (bytes.length < 8 || (!little && !(bytes[0] === 77 && bytes[1] === 77)) || view.getUint16(2,little) !== 42)
        throw Error('Invalid clipboard TIFF');
      const offset = view.getUint32(4,little);
      if (offset < 8 || offset + 2 > bytes.length) throw Error('Invalid TIFF directory');
      const count = view.getUint16(offset,little);
      if (count > 4096 || offset + 2 + count * 12 > bytes.length) throw Error('Invalid TIFF directory');
      let width, height;
      for (let index = 0; index < count; index++) {
        const at = offset + 2 + index * 12, tag = view.getUint16(at,little);
        if (tag !== 256 && tag !== 257) continue;
        const type = view.getUint16(at + 2,little);
        if (![3,4].includes(type) || view.getUint32(at + 4,little) !== 1) throw Error('Invalid TIFF dimensions');
        const value = type === 3 ? view.getUint16(at + 8,little) : view.getUint32(at + 8,little);
        if (tag === 256) width = value; else height = value;
      }
      return [width, height];
    }
    if (format === 'jpeg') {
      if (bytes[0] !== 255 || bytes[1] !== 216) throw Error('Invalid clipboard JPEG');
      let offset = 2;
      while (offset < bytes.length) {
        if (bytes[offset++] !== 255) break;
        while (bytes[offset] === 255) offset++;
        const marker = bytes[offset++];
        if (marker === 218 || marker === 217) break;
        if (marker === 1 || marker >= 208 && marker <= 215) continue;
        if (offset + 2 > bytes.length) break;
        const length = view.getUint16(offset);
        if (length < 2 || offset + length > bytes.length) break;
        if ([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker)) {
          if (length < 8) break;
          return [view.getUint16(offset + 5), view.getUint16(offset + 3)];
        }
        offset += length;
      }
      throw Error('JPEG dimensions unavailable');
    }
    throw Error('Unsupported clipboard image format');
  }
  function encoded(format, bytes) {
    if (!bytes.length || bytes.length > helper.MAX_BYTES) throw Error('Clipboard image exceeds limit');
    const [width,height] = dimensions(format,bytes);
    if (!helper.size(width,height)) throw Error('Clipboard image dimensions exceed limit');
    return {type:'image',format,width,height,byteLength:bytes.length,pixels:helper.encode(bytes)};
  }
  Object.assign(helper,{encoded,dimensions});
})();
