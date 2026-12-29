import {Java} from '../../../jni/java.js';
import {previewQR} from './qr-reader.js';

// Android's default NV21 preview starts with width × height luminance bytes.
export default function decodeFrame({width, height}, [frame]) {
  return previewQR(width, height, Java.elements('[B', frame));
}
