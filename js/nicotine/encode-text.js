import { encodeUTF8 } from '../utf8.js';

// Native I/O accepts an ArrayBuffer; byte filters use encodeUTF8's Uint8Array.
export function encodeText(text) { return encodeUTF8(text).buffer; }
