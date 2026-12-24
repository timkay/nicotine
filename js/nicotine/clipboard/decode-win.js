import {outputPointer} from '../text.js';
import {comDispatch, comGuid, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, RPC_E_CHANGED_MODE} from '../com-windows.js';

// Installed Windows Imaging Component decodes PNG/JPEG/TIFF into packed RGBA.
export function decodeClipboardImage(image, bytes) {
  const helper = globalThis.NicotineClipboardImage, [width,height] = helper.dimensions(image.format,bytes);
  if (!helper.size(width,height) || width !== image.width || height !== image.height) throw Error('Invalid clipboard image dimensions');
  const ole = Native.library('ole32.dll'), automation = Native.library('oleaut32.dll');
  const check = status => { if (status < 0) throw Error('Windows clipboard image decoding failed'); };
  const call = (object, slot, ...args) => {
    const result = comDispatch(automation,object,slot,...args);
    check(result.call); check(result.result);
  };
  const initialized = ole.CoInitializeEx(null,COINIT_APARTMENTTHREADED), owned = [];
  if (initialized < 0 && (initialized >>> 0) !== RPC_E_CHANGED_MODE) check(initialized);
  const keep = pointer => { if (Native.isNull(pointer)) throw Error('Cannot decode clipboard image'); owned.push(pointer); return pointer; };
  try {
    const out = new ArrayBuffer(8);
    check(ole.CoCreateInstance(comGuid('{cacaf262-9370-4615-a13b-9f5539da4c0a}'),null,CLSCTX_INPROC_SERVER,
      comGuid('{ec5ec8a9-c395-4314-9c77-54d7a935ff70}'),out));
    const factory = keep(outputPointer(out));
    const stream = keep(Native.library('shlwapi.dll').ptr.SHCreateMemStream(bytes.buffer,bytes.length));
    call(factory,4,stream,null,0,out); // CreateDecoderFromStream
    const decoder = keep(outputPointer(out));
    call(decoder,13,0,out); // GetFrame
    const frame = keep(outputPointer(out)), w = new Uint32Array(1), h = new Uint32Array(1);
    call(frame,3,w.buffer,h.buffer); // GetSize
    if (w[0] !== width || h[0] !== height) throw Error('Clipboard dimensions changed while decoding');
    check(Native.library('windowscodecs.dll').WICConvertBitmapSource(
      comGuid('{f5c7ad2d-6a8d-43dd-a7a8-a29935261ae9}'),frame,out)); // 32bpp RGBA
    const converted = keep(outputPointer(out)), pixels = new Uint8Array(width * height * 4);
    call(converted,7,null,width * 4,pixels.length,pixels.buffer); // CopyPixels
    return helper.image(width,height,pixels);
  } finally {
    try { for (const pointer of owned.reverse()) call(pointer,2); } // Release
    finally { if (initialized >= 0) ole.void.CoUninitialize(); }
  }
}
