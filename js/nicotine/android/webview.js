import { Java } from '../../jni/java.js';
import { File } from '../file.js';
import { AndroidWindowAdapter } from './window.js';

const webViewType = Java.type('android/webkit/WebView');
const pageBridgeType = Java.type('org/nicotine/android/PageBridge');

export class AndroidWebViewAdapter extends AndroidWindowAdapter {
  runWebView(app) {
    this.webview = webViewType.constructor('(Landroid/content/Context;)V')(this.activity);
    const settings = webViewType.method('getSettings', '()Landroid/webkit/WebSettings;')(this.webview);
    const settingsType = Java.type('android/webkit/WebSettings');
    for (const [name, value] of [['setJavaScriptEnabled', true], ['setAllowFileAccess', false],
      ['setAllowContentAccess', false], ['setDomStorageEnabled', false]])
      settingsType.method(name, '(Z)V')(settings, value);
    Java.release(settings);
    // Diagnostics follow the installed APK's development/release flag.
    const info = Java.type('android/content/Context').method('getApplicationInfo', '()Landroid/content/pm/ApplicationInfo;')(this.activity);
    const flags = Java.type('android/content/pm/ApplicationInfo').field('flags', 'I')(info);
    Java.release(info);
    webViewType.staticMethod('setWebContentsDebuggingEnabled', '(Z)V')((flags & 2) !== 0);
    const callback = Java.callback((event, message) => {
      if (!(app.receiveAppHeaderDrag?.(message) || app.receiveThemeMessage(message)) && !app.styledWindow?.receive(message)) app.handleMessage(message);
    });
    this.messageCallback = callback;
    this.pageBridge = pageBridgeType.constructor('(Lorg/nicotine/android/HostActivity;J)V')(this.activity, callback);
    webViewType.method('addJavascriptInterface', '(Ljava/lang/Object;Ljava/lang/String;)V')(this.webview, this.pageBridge, 'Nicotine');
    const client = Java.type('org/nicotine/android/PageClient').constructor('()V')();
    webViewType.method('setWebViewClient', '(Landroid/webkit/WebViewClient;)V')(this.webview, client);
    Java.release(client);
    app.evaluate = code => {
      if (!this.webview) return;
      webViewType.method('evaluateJavascript', '(Ljava/lang/String;Landroid/webkit/ValueCallback;)V')(this.webview, code, null);
    };
    this.mount(this.webview);
    const bridge = File.fromModule(import.meta, './page.js').text();
    const html = this.document(app.documentHTML).replace(/<head>/i, () => '<head><script>' + bridge + '</script>')
      .replace(/<\/head>/i, '<style>html,body{width:100%;height:100%;} [data-window-resize]{display:none!important;}</style></head>');
    webViewType.method('loadDataWithBaseURL', '(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;)V')(
      this.webview, app.homeURL, html, 'text/html', 'UTF-8', null);
    console.log('Android WebView started');
    return new Promise(resolve => { this.closed = resolve; });
  }

  document(html) { return html; }

  close() {
    if (this.disposed) return;
    if (this.pageBridge) {
      pageBridgeType.method('close', '()V')(this.pageBridge);
      Java.releaseCallback(this.messageCallback);
      Java.release(this.pageBridge);
      this.pageBridge = null;
    }
    if (this.webview) {
      webViewType.method('removeJavascriptInterface', '(Ljava/lang/String;)V')(this.webview, 'Nicotine');
      this.unmount();
      webViewType.method('destroy', '()V')(this.webview);
      Java.release(this.webview);
      this.webview = null;

    }
    super.close();
  }
}
