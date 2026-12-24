import {WebViewWindow} from '../webview-window.js';

const {MobileInput} = await (
  nicotine.platform === 'ios' ? import('./ios/input.js') :
  nicotine.platform === 'android' ? import('./android/input.js') :
  Promise.reject(new Error('Unsupported operating system: ' + nicotine.platform))
);

export class SecureInputWindow extends WebViewWindow {
  constructor(options) {
    const device = new MobileInput();
    super({...options, adapter:device});
    this.device = device;
    device.options = options.input;
  }
  openInput(html, events) {
    this.documentHTML = html;
    this.device.events = events;
    return this.device.runWebView(this);
  }
}
