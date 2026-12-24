import { IOSWebViewAdapter } from '../ios/webview.js';

export function createSettingsAdapter(parent) {
  return new class extends IOSWebViewAdapter {
    constructor() { super(); this.sessionStart = 0; }
    prepareApplication(app) {
      this.app = app;
      super.prepareApplication(app);
    }
    mount(view, keyboard) {
      this.controller = this.ui.create('UIViewController');
      this.controller.void['setModalPresentationStyle:'](0n);
      super.mount(view, keyboard);
      parent.adapter.controller.void['presentViewController:animated:completion:'](this.controller.handle, Native.u8(1), null);
    }
    document(html) {
      html = html.replace('</head>', '<style>#top,#startup{display:none!important}</style></head>');
      return html.replace('</body>', '<button style="position:fixed;right:16px;bottom:16px" onclick="window.webkit.messageHandlers.windowAction.postMessage(JSON.stringify({action:\'quit\'}))">Close</button></body>');
    }
    idle() { this.ui.idle(); }
    quit() { this.app.quit(); }
    close() {
      if (this.disposed) return;
      parent.adapter.controller.void['dismissViewControllerAnimated:completion:'](Native.u8(0), null);
      super.close();
      // Release native callbacks after the bridge invocation has returned.
      parent.adapter.ui.deferred.push(() => this.ui.idle());
    }
  }();
}
