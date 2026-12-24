import { Java } from '../../jni/java.js';
import { AndroidWebViewAdapter } from '../android/webview.js';

const dialogType = Java.type('android/app/Dialog');

export function createSettingsAdapter(parent) {
  return new class extends AndroidWebViewAdapter {
    mount(content) {
      this.dialog = dialogType.constructor('(Landroid/content/Context;)V')(this.activity);
      dialogType.method('setContentView', '(Landroid/view/View;)V')(this.dialog, content);
      this.dismissListener = Java.proxy(['android/content/DialogInterface$OnDismissListener'], () => this.app.quit());
      dialogType.method('setOnDismissListener', '(Landroid/content/DialogInterface$OnDismissListener;)V')(this.dialog, this.dismissListener.object);
      dialogType.method('setTitle', '(Ljava/lang/CharSequence;)V')(this.dialog, this.app.title);
      dialogType.method('show', '()V')(this.dialog);
      const window = dialogType.method('getWindow', '()Landroid/view/Window;')(this.dialog);
      Java.type('android/view/Window').method('setLayout', '(II)V')(window, -1, -1);
      Java.release(window);
    }
    prepareApplication(app) {
      this.app = app;
      super.prepareApplication(app);
    }
    unmount() {
      if (!this.dialog) return;
      dialogType.method('setOnDismissListener', '(Landroid/content/DialogInterface$OnDismissListener;)V')(this.dialog, null);
      dialogType.method('dismiss', '()V')(this.dialog);
      this.dismissListener.close();
      Java.release(this.dialog);
      this.dialog = null;
    }
    document(html) {
      html = html.replace('</head>', '<style>#top,#startup{display:none!important}</style></head>');
      return html.replace('</body>', '<button id="settings-close" style="position:fixed;right:16px;bottom:16px" onclick="window.Nicotine.postMessage(JSON.stringify({action:\'quit\'}))">Close</button></body>');
    }
  }();
}
