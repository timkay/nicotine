import { Win32WebViewAdapter } from '../../webview2/adapter.js';
export class Adapter extends Win32WebViewAdapter {
  attachParent(child,parent) { child.setWindowParent('win32:' + Native.address(parent.window)); }
}
