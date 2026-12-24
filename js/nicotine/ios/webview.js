import { IOSWindowAdapter } from './window.js';
import { Storage } from '../storage.js';

// WKWebView and its security policy are app source, reached through Objective-C
// ABI calls. No app-specific C exports are needed by this adapter.
export class IOSWebViewAdapter extends IOSWindowAdapter {
  prepareApplication(app) {
    app.windows = false;
    app.libc = Native.library('/usr/lib/libSystem.B.dylib');
    app.kernel = null;
    app.configRoot = app.environment('HOME') + '/Library/Application Support';
    app.directory = new Storage().userDirectory() + '/' + app.id;
    app.mkdir(app.directory);
    app.state.top = false;
    app.login = {enabled: () => false,
      set: () => { throw Error('Start at login is unavailable on iPhone.'); }};
  }

  runWebView(app) {
    const ui = this.ui;
    ui.framework('WebKit');
    const type = ui.subclass('NSObject', 'WebView', type => {
      ui.method(type, 'userContentController:didReceiveScriptMessage:', 'void', [null, null], 'v@:@@',
        (_self, _cmd, _controller, pointer) => {
          const message = ui.object(pointer), body = ui.object(message.ptr.body());
          if (Native.address(message.ptr.webView()) !== Native.address(this.web.handle) ||
              !ui.object(message.ptr.frameInfo()).u8.isMainFrame() ||
              !body.u8['isKindOfClass:'](ui.klass('NSString').handle) || body.u64.length() > 1048576n) return;
          const text = ui.text(body.handle);
          if (!(app.receiveAppHeaderDrag?.(text) || app.receiveThemeMessage(text)) && !app.styledWindow?.receive(text)) app.handleMessage(text);
        });
      ui.method(type, 'webView:decidePolicyForNavigationAction:decisionHandler:', 'void', [null, null, null], 'v@:@@@?',
        (_self, _cmd, _web, pointer, decision) => {
          const action = ui.object(pointer);
          const frame = action.ptr.targetFrame();
          const initial = this.initialNavigation && !Native.isNull(frame) &&
            ui.object(frame).u8.isMainFrame() && action.i64.navigationType() === -1n;
          if (initial) this.initialNavigation = false;
          ui.invokeBlock(decision, 'void', initial ? 1n : 0n);
          if (!initial) this.followLink(action);
        });
      ui.method(type, 'webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:', 'ptr',
        [null, null, null, null], '@@:@@@@', (_self, _cmd, _web, _configuration, action) => {
          this.followLink(ui.object(action));
          return null;
        });
      ui.method(type, 'webViewWebContentProcessDidTerminate:', 'void', [null], 'v@:@', () => {
        this.quit();
        this.showError(Error('The web view stopped. Reopen the app to reconnect; saved settings and history are retained.'));
      });
      ui.method(type, 'webView:didFailProvisionalNavigation:withError:', 'void', [null, null, null], 'v@:@@@',
        (_self, _cmd, _web, _navigation, pointer) => {
          const error = ui.object(pointer);
          if (error.i64.code() !== -999n) this.showError(Error(ui.text(error.ptr.localizedDescription())));
        });
    }, ['WKScriptMessageHandler', 'WKNavigationDelegate', 'WKUIDelegate']);
    this.delegate = ui.own(type.ptr.new());
    const configuration = ui.create('WKWebViewConfiguration');
    configuration.void['setWebsiteDataStore:'](ui.klass('WKWebsiteDataStore').ptr.nonPersistentDataStore());
    this.messages = ui.object(configuration.ptr.userContentController());
    this.messages.void['addScriptMessageHandler:name:'](this.delegate.handle, ui.string('windowAction'));
    this.web = ui.own(ui.object(ui.klass('WKWebView').ptr.alloc()).ptr['initWithFrame:configuration:'](
      ui.rectangle(0.0, 0.0, 0.0, 0.0), configuration.handle));
    this.web.void['setNavigationDelegate:'](this.delegate.handle);
    this.web.void['setUIDelegate:'](this.delegate.handle);
    const scroll = ui.object(this.web.ptr.scrollView());
    scroll.void['setContentInsetAdjustmentBehavior:'](2n);
    scroll.void['setBounces:'](Native.u8(0));
    this.mount(this.web, true);
    app.evaluate = source => {
      if (!this.disposed) this.web.void['evaluateJavaScript:completionHandler:'](ui.string(source), null);
    };
    const html = this.document(app.documentHTML).replace('</head>',
      '<style>html,body{width:100%;height:100%} [data-window-resize]{display:none!important} input,textarea,select,[contenteditable]{font-size:16px}</style></head>');
    this.initialNavigation = true;
    this.web.ptr['loadHTMLString:baseURL:'](ui.string(html),
      ui.klass('NSURL').ptr['URLWithString:'](ui.string(app.homeURL)));
    return new Promise(resolve => { this.closed = resolve; });
  }

  document(html) { return html; }
  followLink(action) {
    if (action.i64.navigationType() !== 0n) return;
    const request = this.ui.object(action.ptr.request());
    this.openURL(this.ui.text(this.ui.object(request.ptr.URL()).ptr.absoluteString()));
  }
  openURL(url) {
    if (!/^https?:\/\//i.test(url)) return;
    const ui = this.ui;
    ui.object(ui.klass('UIApplication').ptr.sharedApplication()).void['openURL:options:completionHandler:'](
      ui.klass('NSURL').ptr['URLWithString:'](ui.string(url)), ui.klass('NSDictionary').ptr.dictionary(), null);
  }
  close() {
    if (this.disposed) return;
    this.messages?.void['removeScriptMessageHandlerForName:'](this.ui.string('windowAction'));
    this.web?.void['setNavigationDelegate:'](null);
    this.web?.void['setUIDelegate:'](null);
    this.web?.void.stopLoading();
    this.web?.void.removeFromSuperview();
    super.close();
  }
}
