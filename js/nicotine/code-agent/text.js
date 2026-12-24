import {encodeText} from '../encode-text.js';
export {utf8 as decode} from '../text.js';
export function encode(text) { return new Uint8Array(encodeText(text)); }
