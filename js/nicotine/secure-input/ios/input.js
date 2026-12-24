import {IOSWebViewAdapter} from '../../ios/webview.js';
import {IOSVault} from './vault.js';

const algorithms = {SHA1:[0, 20], SHA256:[2, 32], SHA512:[4, 64]};
let commonCrypto;
function digest(name, decoded, counter) {
  const [algorithm, length] = algorithms[name];
  commonCrypto ||= Native.library('/usr/lib/system/libcommonCrypto.dylib');
  const key = Uint8Array.from(decoded);
  decoded.fill(0);
  const message = new DataView(new ArrayBuffer(8));
  message.setBigUint64(0, counter);
  const output = new Uint8Array(length);
  try {
    commonCrypto.void.CCHmac(algorithm, key.buffer, BigInt(key.length), message.buffer, 8n, output.buffer);
    return Array.from(output, byte => byte.toString(16).padStart(2, '0')).join('');
  } finally { key.fill(0); output.fill(0); }
}

export class MobileInput extends IOSWebViewAdapter {
  get supportsKeyboard() { return false; }
  get unlocked() { return !!this.vault?.accounts; }
  get foreground() { return this.active; }
  get hasAccounts() { return !this.unlocked || this.vault.accounts.length > 0; }
  hmac(name, secret, counter) { return digest(name, secret, counter); }
  runWebView(app) {
    this.vault = new IOSVault(this.ui, app.identifier, this.options.reason);
    this.app = app;
    this.events.refresh();
    this.watch(() => { if (this.unlocked) this.events.refresh(); }, 1000);
    return super.runWebView(app);
  }
  unlock() {
    try { this.vault.unlock(); this.authError = ''; }
    catch (error) { this.authError = error.message; }
    this.events.refresh();
  }
  pause() {
    this.vault?.lock();
    if (this.vault) this.events.refresh();
  }
  resume() { if (this.vault) this.events.refresh(); }
  close() { this.vault?.lock(); super.close(); }
  openVault() {
    return {
      snapshot: () => this.vault.accounts.map(record => ({...record})),
      save: records => { this.vault.save(records); this.events.refresh(); },
      close: () => this.vault.lock(),
    };
  }
  newAccountId() {
    const uuid = this.ui.object(this.ui.klass('NSUUID').ptr.UUID());
    return this.ui.text(uuid.ptr.UUIDString());
  }
  readQR(image) {
    const ui = this.ui;
    ui.framework('CoreImage');
    const data = ui.object(ui.klass('NSData').ptr.alloc()).ptr['initWithBase64EncodedString:options:'](ui.string(image), 0n);
    if (Native.isNull(data)) throw Error('Invalid QR image');
    try {
      const photo = ui.klass('CIImage').ptr['imageWithData:'](data);
      if (Native.isNull(photo)) throw Error('Cannot read the image');
      const detector = ui.klass('CIDetector').ptr['detectorOfType:context:options:'](ui.constant('CIDetectorTypeQRCode'), null, null);
      const features = ui.object(ui.object(detector).ptr['featuresInImage:'](photo));
      if (features.u64.count() !== 1n) throw Error('Choose an image with one QR code');
      return ui.text(ui.object(features.ptr.firstObject()).ptr.messageString());
    } finally { ui.object(data).void.release(); }
  }
  copySensitive(code) {
    const board = this.ui.object(this.ui.klass('UIPasteboard').ptr.generalPasteboard());
    board.void['setString:'](this.ui.string(code));
  }
}
