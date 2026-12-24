import {loadMacFramework} from '../framework-macos.js';
import {utf8} from '../text.js';
import {ClipboardState, clipboardBytes, TEXT_LIMIT} from './text.js';
import './image.js';
import './encoded-image.js';

export class Clipboard extends ClipboardState {
  constructor() {
    super();
    this.system = Native.library('/usr/lib/libSystem.B.dylib');
    loadMacFramework('AppKit', 'NSPasteboard');
    this.objc = Native.library('/usr/lib/libobjc.A.dylib');
    this.stringClass = Native.objc(this.objc.ptr.objc_getClass('NSString'));
    const boardClass = Native.objc(this.objc.ptr.objc_getClass('NSPasteboard'));
    this.board = Native.objc(boardClass.ptr.generalPasteboard());
    this.type = Native.objc(this.string('public.utf8-plain-text'));
    this.type.ptr.retain();
  }
  string(text) { return this.stringClass.ptr['stringWithUTF8String:'](text); }
  imageApi() {
    this.cg ??= Native.library('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics');
    this.io ??= Native.library('/System/Library/Frameworks/ImageIO.framework/ImageIO');
    this.cf ??= Native.library('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
  }
  readImage(data) {
    this.imageApi();
    const helper = globalThis.NicotineClipboardImage, owned = [];
    const own = pointer => {
      if (Native.isNull(pointer)) throw Error('Cannot decode clipboard image');
      owned.push(pointer); return pointer;
    };
    try {
      // ImageIO inspects dimensions before decoding potentially compressed data.
      const source = own(this.io.ptr.CGImageSourceCreateWithData(data, null));
      const properties = Native.objc(own(this.io.ptr.CGImageSourceCopyPropertiesAtIndex(source, 0n, null)));
      const dimension = key => {
        const value = properties.ptr['objectForKey:'](this.string(key));
        return Native.isNull(value) ? 0 : Number(Native.objc(value).u64.unsignedLongLongValue());
      };
      const width = dimension('PixelWidth'), height = dimension('PixelHeight');
      if (!helper.size(width, height)) throw Error('Clipboard image exceeds limit');
      const image = own(this.io.ptr.CGImageSourceCreateImageAtIndex(source, 0n, null));
      if (Number(this.cg.u64.CGImageGetWidth(image)) !== width || Number(this.cg.u64.CGImageGetHeight(image)) !== height)
        throw Error('Clipboard image dimensions changed while decoding');
      const space = own(this.cg.ptr.CGColorSpaceCreateDeviceRGB());
      const pixels = new Uint8Array(width * height * 4);
      // Explicit 8-bit big-endian RGBA, premultiplied alpha. Never interpret
      // an arbitrary native NSBitmapImageRep layout as packed RGBA.
      const context = own(this.cg.ptr.CGBitmapContextCreate(pixels.buffer, BigInt(width), BigInt(height),
        8n, BigInt(width * 4), space, 0x4001));
      const rectangle = Native.struct([['f64', 'f64'], ['f64', 'f64']], new Float64Array([0.0, 0.0, width, height]).buffer);
      this.cg.void.CGContextDrawImage(context, rectangle, image);
      for (let index = 0; index < pixels.length; index += 4) {
        const alpha = pixels[index + 3];
        for (let channel = 0; channel < 3; channel++)
          pixels[index + channel] = alpha ? Math.min(255, Math.round(pixels[index + channel] * 255 / alpha)) : 0;
      }
      return helper.image(width, height, pixels);
    } finally { for (const pointer of owned.reverse()) this.cf.void.CFRelease(pointer); }
  }
  readContent(callback, force = false, encoded = false) {
    if (this.closed || (!force && this.board.i64.changeCount() === this.version)) { callback(null, null); return; }
    const pool = Native.objc(Native.objc(this.objc.ptr.objc_getClass('NSAutoreleasePool')).ptr.new());
    let content = null, failure = null, found = false;
    try {
      const version = this.board.i64.changeCount();
      for (const type of ['public.png', 'public.tiff']) {
        const data = this.board.ptr['dataForType:'](this.string(type));
        if (Native.isNull(data)) continue;
        found = true;
        const length = Number(Native.objc(data).u64.length());
        if (!length || length > globalThis.NicotineClipboardImage.MAX_BYTES) throw Error('Clipboard image exceeds limit');
        let image;
        if (encoded) {
          const bytes = new Uint8Array(length);
          this.system.ptr.memcpy(bytes.buffer,Native.objc(data).ptr.bytes(),BigInt(length));
          image = globalThis.NicotineClipboardImage.encoded(type === 'public.png' ? 'png' : 'tiff',bytes);
        } else image = this.readImage(data);
        this.version = version;
        if (force || image.width !== this.lastImage?.width || image.height !== this.lastImage?.height || image.pixels !== this.lastImage?.pixels)
          content = image;
        this.lastImage = image; this.lastText = undefined;
        break;
      }
    } catch (error) { failure = error; }
    finally { pool.void.drain(); }
    if (!found && !failure) { this.read(callback, force); return; }
    callback(failure, content);
  }
  writeImage(image) {
    if (this.closed) throw Error('Clipboard is closed');
    const pixels = globalThis.NicotineClipboardImage.decode(image);
    const pool = Native.objc(Native.objc(this.objc.ptr.objc_getClass('NSAutoreleasePool')).ptr.new());
    let bitmap = null;
    try {
      if (image.format) {
        const helper = globalThis.NicotineClipboardImage, [width,height] = helper.dimensions(image.format,pixels);
        if (!helper.size(width,height) || width !== image.width || height !== image.height) throw Error('Invalid clipboard image dimensions');
        const data = Native.objc(this.objc.ptr.objc_getClass('NSData')).ptr['dataWithBytes:length:'](pixels.buffer,BigInt(pixels.length));
        this.board.i64.clearContents();
        if (!this.board.u8['setData:forType:'](data,this.string('public.' + image.format))) throw Error('Cannot write clipboard image');
        this.lastImage = image; this.lastText = undefined; this.version = this.board.i64.changeCount();
        return true;
      }
      const allocated = Native.objc(Native.objc(this.objc.ptr.objc_getClass('NSBitmapImageRep')).ptr.alloc());
      const pointer = allocated.ptr['initWithBitmapDataPlanes:pixelsWide:pixelsHigh:bitsPerSample:samplesPerPixel:hasAlpha:isPlanar:colorSpaceName:bitmapFormat:bytesPerRow:bitsPerPixel:'](
        null, BigInt(image.width), BigInt(image.height), 8n, 4n, true, false,
        this.string('NSDeviceRGBColorSpace'), 2n, BigInt(image.width * 4), 32n);
      if (Native.isNull(pointer)) throw Error('Cannot allocate clipboard image');
      bitmap = Native.objc(pointer);
      // NSAlphaNonpremultipliedBitmapFormat with alpha last explicitly matches
      // the wire representation; NSBitmapImageRep owns the destination storage.
      const destination = bitmap.ptr.bitmapData();
      if (Native.isNull(destination)) throw Error('Cannot allocate clipboard pixels');
      this.system.ptr.memcpy(destination, pixels.buffer, BigInt(pixels.length));
      const properties = Native.objc(this.objc.ptr.objc_getClass('NSDictionary')).ptr.dictionary();
      const png = bitmap.ptr['representationUsingType:properties:'](4n, properties);
      if (Native.isNull(png)) throw Error('Cannot encode clipboard image');
      this.board.i64.clearContents();
      if (!this.board.u8['setData:forType:'](png, this.string('public.png'))) throw Error('Cannot write clipboard image');
      this.lastImage = image; this.lastText = undefined;
      this.version = this.board.i64.changeCount();
      return true;
    } finally { bitmap?.void.release(); pool.void.drain(); }
  }
  read(callback, force = false) {
    if (this.closed) { callback(null, null); return; }
    let text = null, failure = null;
    try {
      const version = this.board.i64.changeCount();
      if (force || version !== this.version) {
        const value = this.board.ptr['stringForType:'](this.type.ptr.self());
        if (!Native.isNull(value)) {
          const string = Native.objc(value);
          const length = Number(string.u64['lengthOfBytesUsingEncoding:'](4n));
          if (length > TEXT_LIMIT) throw Error('Clipboard text exceeds one MiB');
          const pointer = string.ptr.UTF8String();
          if (Native.isNull(pointer)) throw Error('Cannot decode clipboard text');
          const bytes = new ArrayBuffer(length);
          if (length) this.system.ptr.memcpy(bytes, pointer, BigInt(length));
          text = utf8(bytes);
          clipboardBytes(text);
        }
        this.version = version;
        text = this.result(text, force);
        this.lastImage = undefined;
      }
    } catch (error) { failure = error; }
    callback(failure, text);
  }
  write(text) {
    if (this.closed) throw Error('Clipboard is closed');
    clipboardBytes(text);
    const string = this.string(text);
    this.board.i64.clearContents();
    if (!this.board.u8['setString:forType:'](string, this.type.ptr.self())) throw Error('Cannot write clipboard text');
    this.lastText = text;
    this.lastImage = undefined;
    this.version = this.board.i64.changeCount();
    return true;
  }
  close() {
    if (this.closed) return;
    super.close();
    this.type.void.release();
  }
}
