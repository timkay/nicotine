import { File } from '../file.js';

// Keep WebView image validation and the native clipboard on the same codec.
export function clipboardImageScripts() {
  return File.fromModule(import.meta, './image.js').text() + '\n' +
    File.fromModule(import.meta, './encoded-image.js').text();
}
