import {loadMacFramework} from './framework-macos.js';
import { menuLabels } from './menu-model.js';
import { recoverMacWindow } from './window-visibility-macos.js';
import { MacStyledWindow } from './styled-window/mac.js';
import { setApplicationIcon } from './icon-macos.js';
import { MacAdapter } from './adapter-macos.js';
import {installMacDock, installMacDockHost} from './dock/mac.js';
import {macDocumentMenu} from './titlebar-menu/mac.js';
import { macMenuDot } from './updates/menu-dot-macos.js';
import {inactiveMacHover} from './hover/mac.js';
import {File} from './file.js';
import {macWindowControls} from './app-header/header.js';

let nextWindow = 0;

export class MacWebViewAdapter extends MacAdapter {
  toggleMaximize(app) { Native.objc(app.window).void['zoom:'](null); }
  sessionViews = [];
  beginSession() {
    const objc = Native.library('/usr/lib/libobjc.A.dylib');
    this.sessionPool = objc.ptr.objc_autoreleasePoolPush();
  }
  runSession() { this.application.void.run(); }
  exitSession() { this.application.void['stop:'](null); }
  endSession() {
    for (const view of [...this.sessionViews]) view.dispose();
    this.sessionViews = [];
    Native.library('/usr/lib/libobjc.A.dylib').void.objc_autoreleasePoolPop(this.sessionPool);
  }
  runWebView(app) {
    loadMacFramework('AppKit', 'NSApplication');
    loadMacFramework('WebKit', 'WKWebView');
    const objc = Native.library('/usr/lib/libobjc.A.dylib');
    const cls = name => Native.objc(objc.ptr.objc_getClass(name));
    const object = pointer => {
      const value = Native.objc(pointer);
      Object.defineProperty(value, 'handle', {value: pointer});
      return value;
    };
    const text = value => cls('NSString').ptr['stringWithUTF8String:'](value);
    const sel = name => objc.ptr.sel_registerName(name);
    const rectangleType = [['f64', 'f64'], ['f64', 'f64']];
    const rectangle = (x, y, width, height) => Native.struct(rectangleType, new Float64Array([x, y, width, height]).buffer);
    const pool = app.sessionMode ? null : objc.ptr.objc_autoreleasePoolPush();
    const application = object(cls('NSApplication').ptr.sharedApplication());
    this.application = application;
    application['setActivationPolicy:'](0n);
    setApplicationIcon();
    const callbacks = [];
    const windowNumber = ++nextWindow;
    function subclass(parent, name, methods) {
      name += windowNumber;
      const type = objc.ptr.objc_allocateClassPair(objc.ptr.objc_getClass(parent), name, 0n);
      app.check(!Native.isNull(type), `Cannot create ${name}`);
      for (const [name, result, args, encoding, fn] of methods) {
        const callback = Native.callback.returns(result)(null, null, ...args, fn);
        callbacks.push(callback);
        app.check(objc.u8.class_addMethod(type, sel(name), callback, encoding), `Cannot add ${name}`);
      }
      objc.void.objc_registerClassPair(type);
      return Native.objc(type);
    }
    // Optional header strip: a second, local web view above the main one for
    // apps whose remote page cannot host the shared header bar.
    const strip = app.headerStrip?.() || null;
    let header = null, headerConfiguration = null;
    let window, web, documentMenu, barHoverOwner, quitting = false, fittingVideo = false, disposed = false;
    const menuItems = [];
    function saveFrame() {
      if (!window || app.dockGuest?.host || app.engineTest || app.state.fullscreen || window.u8.isMiniaturized() || window.u8.isZoomed()) return;
      const [x, y, width, height] = new Float64Array(window.frame.returns(rectangleType)());
      Object.assign(app.state, {x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height)});
      app.recordWindowGeometry([app.state.x, app.state.y, app.state.width, app.state.height]);
      app.save();
    }
    app.saveBeforeReload = saveFrame;
    function quit() {
      if (quitting) return;
      quitting = true;
      saveFrame();
      try {
        app.onDockShutdown?.();
        app.dockGuest?.close();
        app.dockNative?.close();
      } catch (error) { console.error('Cannot finish Dock shutdown: ' + error.message); }
      if (app.sessionMode) { app.onClosed(); app.dispose?.(); }
      else {
        application.void['stop:'](null);
        // stop: takes effect after event dispatch. A reload requested by an
        // NSTimer also needs an event to wake the AppKit event loop.
        const event = cls('NSEvent').ptr['otherEventWithType:location:modifierFlags:timestamp:windowNumber:context:subtype:data1:data2:'](
          15n, Native.struct(['f64', 'f64'], new Float64Array([0, 0]).buffer), 0n, 0.0, 0n, null, 0, 0n, 0n);
        application.void['postEvent:atStart:'](event, true);
      }
    }
    function syncMenus() {
      for (const [item, tag] of menuItems) {
        const update = app.updateMenuItems[tag - 10];
        item.void['setState:'](BigInt(update ? Number(!!update.checked) : tag === 1 ? Number(app.state.compact) : tag === 4 ? Number(app.state.top) : tag === 5 ? Number(app.login.enabled()) : 0));
        if (update) {
          item.void['setTitle:'](text(update.label));
          item.void['setEnabled:'](Native.u8(update.enabled === false ? 0 : 1));
        }
      }
    }
    app.refreshUpdateMenu = syncMenus;
    function applyFocus() {
      web.void['evaluateJavaScript:completionHandler:'](text(app.pageScript()), null);
      app.save(); syncMenus();
    }
    function navigateHome() {
      if (app.documentHTML !== null) { web.ptr['loadHTMLString:baseURL:'](text(app.documentHTML), cls('NSURL').ptr['URLWithString:'](text(app.homeURL))); return; }
      const url = cls('NSURL').ptr['URLWithString:'](text(app.homeURL));
      web.ptr['loadRequest:'](cls('NSURLRequest').ptr['requestWithURL:'](url));
    }
    const delegateClass = subclass('NSObject', 'NicotineWebViewDelegate', [
      // AppKit can terminate the process without returning from its run loop.
      ['applicationWillTerminate:', 'void', [null], 'v@:@', () => app.onWillTerminate?.()],
      ['application:openFiles:', 'void', [null, null], 'v@:@@', (_self, _selector, _application, files) => {
        if (app.openPath && object(files).u64.count() > 0n) {
          const path = object(object(files).ptr['objectAtIndex:'](0n)).str.UTF8String();
          if (app.pageReady) app.openPath(path); else app.selection = path;
          application.void['replyToOpenOrPrint:'](0n);
        }
      }],
      ['applicationShouldHandleReopen:hasVisibleWindows:', 'u8', [null, false], 'B@:@B', () => {
        app.logDiagnostic?.('dock-reopen');
        app.raise?.(); return true;
      }],
      ['webViewWebContentProcessDidTerminate:', 'void', [null], 'v@:@', () => {
        (app.logDiagnostic || app.parent?.logDiagnostic)?.('web-content-terminated', {title: app.title});
      }],
      ['windowShouldClose:', 'u8', [null], 'B@:@', () => app.onCloseRequested?.() !== false],
      ['windowWillClose:', 'void', [null], 'v@:@', quit],
      ['performBarClose:', 'void', [null], 'v@:@', () => app.requestClose()],
      ['performBarMinimize:', 'void', [null], 'v@:@', () => app.minimize()],
      ['performBarZoom:', 'void', [null], 'v@:@', () => window.void['zoom:'](null)],
      ['windowDidBecomeKey:', 'void', [null], 'v@:@', () => {
        if (menuBar) application.void['setMainMenu:'](menuBar.handle);
        app.evaluate?.('window.nicotineInactiveHover?.(null)');
      }],
      ['sessionTick:', 'void', [null], 'v@:@', () => { app.pollReload(); app.sessionTick?.(); documentMenu?.poll(); }],
      ['performDocumentMenu:', 'void', [null], 'v@:@', (_self, _selector, sender) => documentMenu?.activate(Number(object(sender).i64.tag()))],
      ['showDocumentMenu:', 'void', [null], 'v@:@', () => app.showDockMenu?.()],
      ['mouseEntered:', 'void', [null], 'v@:@', () => { if (web) web.void['evaluateJavaScript:completionHandler:'](text('if(window.nicotineViewHover) window.nicotineViewHover(true);'), null); }],
      ['mouseExited:', 'void', [null], 'v@:@', () => { if (web) web.void['evaluateJavaScript:completionHandler:'](text('if(window.nicotineViewHover) window.nicotineViewHover(false);'), null); }],
      ['windowDidMove:', 'void', [null], 'v@:@', () => { saveFrame(); app.dockNative?.layout(app.selected, app.rect); }],
      ['windowWillEnterFullScreen:', 'void', [null], 'v@:@', () => { saveFrame(); app.state.fullscreen = true; app.save(); }],
      ['windowDidExitFullScreen:', 'void', [null], 'v@:@', () => { app.state.fullscreen = false; saveFrame(); app.save(); }],
      ['windowDidResize:', 'void', [null], 'v@:@', () => {
        if (!app.dockGuest?.host && app.state.compact && !app.state.fullscreen && !fittingVideo && web && !window.u8.isZoomed()) {
          fittingVideo = true;
          const frame = new Float64Array(window.frame.returns(rectangleType)());
          const contentFrame = new Float64Array(object(window.ptr.contentView()).bounds.returns(rectangleType)());
          const [width, height] = app.fitVideoFrame(frame[2], frame[3], app.state.width, app.state.height,
            frame[2] - contentFrame[2], frame[3] - contentFrame[3], app.aspectRatio);
          window.void['setFrame:display:'](rectangle(frame[0], frame[1] + frame[3] - height, width, height), true);
          fittingVideo = false;
        }
        saveFrame();
      }],
      ['webView:didFinishNavigation:', 'void', [null, null], 'v@:@@', () => {
        (app.logDiagnostic || app.parent?.logDiagnostic)?.('navigation-finished', {title: app.title});
        if (app.dockGuest?.host) app.evaluate(`window.nicotineToolbar?.setDocked(true); document.documentElement.classList.add('nicotine-docked');`);
        if (app.engineTest) web.void['evaluateJavaScript:completionHandler:'](text(`window.webkit.messageHandlers.capabilities.postMessage(${app.engineProbe})`), null);
        else applyFocus();
      }],
      ['userContentController:didReceiveScriptMessage:', 'void', [null, null], 'v@:@@', (_self, _selector, _controller, message) => {
        const result = object(object(message).ptr.body()).str.UTF8String();
        if (!app.engineTest) {
          if (strip?.receive?.(result)) return;
          if (documentMenu?.receive(result)) return;
          if ((app.receiveAppHeaderDrag?.(result) || app.receiveThemeMessage(result)) || app.styledWindow?.receive(result)) return;
          if (app.sessionMessage) app.sessionMessage(result);
          if (app.handleMessage && app.documentHTML !== null) { app.handleMessage(result); return; }
          if (result === 'drag' && !app.state.fullscreen) window.void['performWindowDragWithEvent:'](application.ptr.currentEvent());
          if (result === 'fullscreen' || result === 'exit-fullscreen' && app.state.fullscreen) window.void['toggleFullScreen:'](null);
          return;
        }
        console.log('Nicotine engine capabilities:', result);
        const capabilities = JSON.parse(result);
        app.libc.void.exit(capabilities.webrtc === 'function' && capabilities.h264 ? 0 : 1);
      }],
      ['performViewAction:', 'void', [null], 'v@:@', (_self, _selector, sender) => {
        const action = Number(object(sender).i64.tag());
        const update = app.updateMenuItems[action - 10];
        if (update) { app.updateAction(update.id); return; }
        if (action === 1) { app.state.compact = true; applyFocus(); }
        if (action === 2) {
          if (app.openAnotherCamera) app.openAnotherCamera();
          else { app.state.compact = false; applyFocus(); navigateHome(); }
        }
        if (action === 3) web.ptr.reload();
        if (action === 4) { app.state.top = !app.state.top; window.void['setLevel:'](app.state.top ? 3n : 0n); app.save(); syncMenus(); }
        if (action === 5) { app.login.set(!app.login.enabled()); syncMenus(); }
        if (action === 6) {
          if (app.updateOwner?.separateQuitAction) app.updateOwner.quit();
          else if (app.updateOwner?.requestClose) app.updateOwner.requestClose();
          else window.void['performClose:'](null);
        }
        if (action === 7) app.quitSession();
        if (action === 8) {
          if (app.documentHTML !== null) { app.evaluate("document.getElementById('nicotine-about')?.showModal();"); return; }
          const alert = object(cls('NSAlert').ptr.new());
          try {
            alert.void['setMessageText:'](text('About ' + app.title));
            alert.void['setInformativeText:'](text(app.aboutText));
            alert.ptr['addButtonWithTitle:'](text('Close'));
            if (app.privacyPolicyURL) alert.ptr['addButtonWithTitle:'](text('Privacy Policy'));
            if (alert.i64.runModal() === 1001n) app.openPrivacyPolicy();
          } finally { alert.void.release(); }
        }
      }],
      // Optional app-adapter delegate methods, such as navigation policy,
      // new-window and download handling. Apps without the hook are unchanged.
      ...(this.webDelegateMethods?.(app, {object, cls, text, sel}) || [])
    ]);
    const delegate = object(delegateClass.ptr.new());
    // Child windows keep their own window delegate; Dock reopen belongs to the main app.
    if (app.documentHTML !== null && !app.sessionMode) application.void['setDelegate:'](delegate.handle);
    const windowClass = subclass('NSWindow', 'NicotineWebViewWindow', [
      ['canBecomeKeyWindow', 'i32', [], 'B@:', () => 1],
      ['canBecomeMainWindow', 'i32', [], 'B@:', () => 1],
      ['performKeyEquivalent:', 'i8', [null], 'c@:@', (self, _selector, event) => {
        if (app.nativeInput?.handle(event)) return 1;
        const superclass = new BigUint64Array([Native.address(self), Native.address(objc.ptr.objc_getClass('NSWindow'))]).buffer;
        return objc.i8.objc_msgSendSuper(superclass, sel('performKeyEquivalent:'), event);
      }],
      ['sendEvent:', 'void', [null], 'v@:@', (self, _selector, event) => {
        // Activate before dispatching the first mouse-down to any child view.
        if (object(event).i64.type() === 1n) {
          if (!application.u8.isActive()) application.void['activateIgnoringOtherApps:'](true);
          if (!object(self).u8.isKeyWindow()) object(self).void['makeKeyAndOrderFront:'](null);
        }
        if (app.styledWindow?.native?.resizing && app.styledWindow.native.event(event)) return;
        if (app.nativeInput?.handle(event) || app.styledWindow?.native?.event(event)) return;
        const superclass = new BigUint64Array([Native.address(self), Native.address(objc.ptr.objc_getClass('NSWindow'))]).buffer;
        objc.void.objc_msgSendSuper(superclass, sel('sendEvent:'), event);
        if (object(event).i64.type() === 1n) app.dockNative?.raised();
      }]
    ]);
    const webClass = subclass('WKWebView', 'NicotineWebViewWebView', [
      ['acceptsFirstMouse:', 'i32', [null], 'B@:@', () => 1]
    ]);
    const dragClass = subclass('NSView', 'NicotineWebViewDragView', [
      ['acceptsFirstMouse:', 'i32', [null], 'B@:@', () => 1],
      ['mouseDown:', 'void', [null], 'v@:@', (_self, _selector, event) => window.void['performWindowDragWithEvent:'](event)]
    ]);
    const buttonClass = subclass('NSPopUpButton', 'NicotineWebViewMenuButton', [
      ['acceptsFirstMouse:', 'i32', [null], 'B@:@', () => 1]
    ]);
    const nativeBar = app.styledWindow && macWindowControls(strip ? strip.html : app.documentHTML);
    // Custom chrome still needs AppKit's miniaturizable bit: background apps'
    // red Close action minimizes. Without it miniaturize: silently does nothing.
    // Omit the titled bit so the shared bar remains the only visible chrome.
    const windowStyle = app.decorated ? 15n : app.dashboard ? 0n : nativeBar ? 12n : 8n;
    window = object(object(windowClass.ptr.alloc()).ptr['initWithContentRect:styleMask:backing:defer:'](
      rectangle(100, 100, app.state.width, app.state.height), windowStyle, 2n, false));
    app.window = window.handle;
    window.void['setTitle:'](text(app.windowTitle ?? app.title));
    window.void['setReleasedWhenClosed:'](false);
    window.void['setCollectionBehavior:'](128n);
    window.void['setMinSize:'](Native.struct(['f64', 'f64'], new Float64Array(app.minimumWindowSize || [320, 240]).buffer));
    if (app.state.x !== null && app.state.y !== null) window.void['setFrame:display:'](rectangle(app.state.x, app.state.y, app.state.width, app.state.height), false);
    else window.void.center();
    if (!app.sessionMode || app.cascade) {
      const screen = object(window.ptr.screen());
      const area = Array.from(new Float64Array(screen.visibleFrame.returns(rectangleType)()));
      const frame = Array.from(new Float64Array(window.frame.returns(rectangleType)()));
      window.void['setFrame:display:'](rectangle(...app.placeWindow(frame, area, true)), false);
    }
    window.void['setLevel:'](app.state.top ? 3n : 0n);
    const content = object(window.ptr.contentView());
    if (app.cornerRadius > 0) {
      window.void['setOpaque:'](false);
      window.void['setBackgroundColor:'](cls('NSColor').ptr.clearColor());
      content.void['setWantsLayer:'](true);
      const layer = object(content.ptr.layer());
      layer.void['setCornerRadius:'](app.cornerRadius);
      layer.void['setMasksToBounds:'](true);
    }
    const bounds = new Float64Array(content.bounds.returns(rectangleType)());
    const configuration = object(cls('WKWebViewConfiguration').ptr.new());
    const profile = app.browserProfile;
    const lease = profile.acquire('macos', () => {
      let store;
      if (profile.ephemeral || app.engineTest || app.uiTest) store = cls('WKWebsiteDataStore').ptr.nonPersistentDataStore();
      else if (!profile.id) store = cls('WKWebsiteDataStore').ptr.defaultDataStore();
      else {
        const uuid = object(object(cls('NSUUID').ptr.alloc()).ptr['initWithUUIDString:'](text(profile.id)));
        try { store = cls('WKWebsiteDataStore').ptr['dataStoreForIdentifier:'](uuid.handle); }
        finally { uuid.void.release(); }
      }
      object(store).ptr.retain();
      return store;
    }, store => object(store).void.release());
    configuration.void['setWebsiteDataStore:'](lease.value);
    configuration.void['setMediaTypesRequiringUserActionForPlayback:'](0n);
    const scripts = object(configuration.ptr.userContentController());
    const hoverScript = File.fromModule(import.meta, './hover/page.js').text();
    const script = object(cls('WKUserScript').ptr.alloc()).ptr['initWithSource:injectionTime:forMainFrameOnly:'](text(hoverScript + '\n' + app.pageScript()), 1n, true);
    scripts.void['addUserScript:'](script);
    scripts.void['addScriptMessageHandler:name:'](delegate.handle, text(app.engineTest ? 'capabilities' : 'windowAction'));
    const stripHeight = strip ? strip.height : 0;
    web = object(object(webClass.ptr.alloc()).ptr['initWithFrame:configuration:'](rectangle(0, 0, bounds[2], bounds[3] - stripHeight), configuration.handle));
    if (strip) {
      headerConfiguration = object(cls('WKWebViewConfiguration').ptr.new());
      headerConfiguration.void['setWebsiteDataStore:'](cls('WKWebsiteDataStore').ptr.nonPersistentDataStore());
      object(headerConfiguration.ptr.userContentController()).void['addScriptMessageHandler:name:'](delegate.handle, text('windowAction'));
      header = object(object(webClass.ptr.alloc()).ptr['initWithFrame:configuration:'](rectangle(0, bounds[3] - stripHeight, bounds[2], stripHeight), headerConfiguration.handle));
      header.void['setAutoresizingMask:'](10n); // width, pinned to the top edge
      app.evaluateHeaderStrip = script => { if (!disposed) header.void['evaluateJavaScript:completionHandler:'](text(script), null); };
    }
    app.evaluate = script => { if (!disposed) web.void['evaluateJavaScript:completionHandler:'](text(script), null); };
    app.quit = () => window.void.close();
    app.hide ??= () => { saveFrame(); window.void['orderOut:'](null); };
    app.minimize ??= () => { saveFrame(); window.void['miniaturize:'](null); };
    app.isMinimized ??= () => Boolean(window.u8.isMiniaturized());
    app.showWithoutActivation = () => window.void.orderFrontRegardless();
    app.raise = () => {
      app.lifecycle?.visible();
      window.void['deminiaturize:'](null);
      recoverMacWindow(window);
      window.void['makeKeyAndOrderFront:'](null);
      application.void['activateIgnoringOtherApps:'](true);
      app.logDebug?.('window-raised', {title:app.title, disposed,
        frame:Array.from(new Float64Array(window.frame.returns(rectangleType)())),
        webFrame:Array.from(new Float64Array(web.frame.returns(rectangleType)())),
        loading:!!web.u8.isLoading()});
    };
    app.setTitle = title => window.void['setTitle:'](text(title));
    app.setTopmost = value => window.void['setLevel:'](value ? 3n : 0n);
    app.resizeWindow = (width, height) => {
      const [x, y, oldWidth, oldHeight] = new Float64Array(window.frame.returns(rectangleType)());
      // AppKit uses a bottom-left origin: keep the top-left screen anchor fixed.
      window.void['setFrame:display:'](rectangle(x, y + oldHeight - height, width, height), true);
    };
    app.beginDrag = () => window.void['performWindowDragWithEvent:'](application.ptr.currentEvent());
    if (app.styledWindow) app.styledWindow.native = new MacStyledWindow(app, window, object, cls, rectangle, rectangleType, stripHeight);
    web.void['setAutoresizingMask:'](18n); // width and height
    web.void['setNavigationDelegate:'](delegate.handle);
    if (this.webDelegateMethods) web.void['setUIDelegate:'](delegate.handle);
    content.void['addSubview:'](web.handle);
    if (header) {
      content.void['addSubview:'](header.handle);
      header.ptr['loadHTMLString:baseURL:'](text(strip.html), cls('NSURL').ptr['URLWithString:'](text('https://nicotine.invalid/')));
    }
    if (nativeBar) {
      const controls = [];
      let groupHovered = false;
      const setHovered = (hovered, updateCursor = true) => {
        groupHovered = hovered;
        // Standard buttons draw their ×/–/+ glyphs only when their superview answers
        // _mouseInGroup: with YES; redraw them so the glyph follows the hover.
        // _NSThemeWidget re-reads that state in mouseEnteredOrExited, not on a plain redraw.
        for (const control of controls) {
          if (control.u8['respondsToSelector:'](sel('mouseEnteredOrExited'))) control.void.mouseEnteredOrExited();
          control.void['setNeedsDisplay:'](true);
        }
        if (updateCursor) object(cls('NSCursor').ptr.arrowCursor()).void.set();
      };
      const hoverClass = subclass('NSObject', 'NicotineBarButtonHover', [
        ['mouseEntered:', 'void', [null], 'v@:@', () => setHovered(true)],
        ['mouseExited:', 'void', [null], 'v@:@', () => setHovered(false)]
      ]);
      barHoverOwner = object(hoverClass.ptr.new());
      const groupClass = subclass('NSView', 'NicotineBarButtonGroup', [
        ['_mouseInGroup:', 'i32', [null], 'B@:@', () => groupHovered ? 1 : 0]
      ]);
      const barHeight = app.nativeWindowControlBarHeight || 45.0;
      const group = object(object(groupClass.ptr.alloc()).ptr['initWithFrame:'](rectangle(0, bounds[3] - barHeight, 80.0, barHeight)));
      group.void['setAutoresizingMask:'](8n); // Stay pinned to the top edge.
      content.void['addSubview:'](group.handle);
      group.void['setHidden:'](app.nativeWindowControlsInitiallyHidden === true);
      app.setNativeWindowControlsVisible = visible => group.void['setHidden:'](!visible);
      group.void.release();
      const actions = ['performBarClose:', 'performBarMinimize:', 'performBarZoom:'];
      const count = nativeBar === 'full' ? 3 : 1;
      for (let index = 0; index < count; index++) {
        const pointer = cls('NSWindow').ptr['standardWindowButton:forStyleMask:'](BigInt(index), 15n);
        app.check(!Native.isNull(pointer), 'Cannot create native window control');
        const control = object(pointer);
        const frame = new Float64Array(control.frame.returns(rectangleType)());
        control.void['setFrameOrigin:'](Native.struct(['f64','f64'],
          new Float64Array([14.0 + index * 20.0, barHeight / 2.0 - frame[3] / 2.0]).buffer));
        control.void['setTarget:'](delegate.handle);
        control.void['setAction:'](sel(actions[index]));
        group.void['addSubview:'](pointer);
        controls.push(control);
        const tracking = object(object(cls('NSTrackingArea').ptr.alloc()).ptr['initWithRect:options:owner:userInfo:'](
          rectangle(0, 0, 0, 0), 641n, barHoverOwner.handle, null));
        control.void['addTrackingArea:'](tracking.handle);
        tracking.void.release();
      }
      setHovered(false, false);
    }
    const inactiveHover = inactiveMacHover({app, web, window, application, object, cls, rectangle, subclass});
    documentMenu = macDocumentMenu(app, {object, cls, text, sel, delegate, content, window, rectangle, rectangleType, subclass});
    function makeMenu() {
      const menu = object(cls('NSMenu').ptr.new());
      menu.void['setAutoenablesItems:'](false);
      for (const [title, tag] of [['☰', 0], [app.focusLabel, 1], [app.chooseLabel, 2], ['Reload', 3], [menuLabels.topmost, 4], [menuLabels.startup, 5], ...app.updateMenuItems.map((item, index) => [item.label, index + 10]), [menuLabels.about, 8], ['Quit', 6]]) {
        if (!title) continue;
        if ((app.documentHTML !== null || strip) && [0, 1, 2].includes(tag)) continue;
        const item = object(object(cls('NSMenuItem').ptr.alloc()).ptr['initWithTitle:action:keyEquivalent:'](
          text(title), tag ? sel('performViewAction:') : null, text(tag === 6 ? 'q' : '')));
        item.void['setTarget:'](delegate.handle);
        item.void['setTag:'](BigInt(tag));
        if ([1, 4, 5, 10].includes(tag)) {
          item.void['setOffStateImage:'](cls('NSImage').ptr['imageWithSystemSymbolName:accessibilityDescription:'](text('square'), null));
          item.void['setOnStateImage:'](cls('NSImage').ptr['imageWithSystemSymbolName:accessibilityDescription:'](text('checkmark.square'), null));
        }
        menu.void['addItem:'](item.handle);
        menuItems.push([item, tag]);
      }
      return menu;
    }
    const drag = object(object(dragClass.ptr.alloc()).ptr['initWithFrame:'](rectangle(bounds[2] - 140, bounds[3] - 80, 80, 36)));
    drag.void['setAutoresizingMask:'](9n);
    if (app.documentHTML === null && !strip) content.void['addSubview:'](drag.handle);
    const button = object(object(buttonClass.ptr.alloc()).ptr['initWithFrame:pullsDown:'](rectangle(bounds[2] - 52, bounds[3] - 76, 48, 30), true));
    button.void['setAutoresizingMask:'](9n); // pin top-right
    button.void['setBordered:'](false);
    button.void['setMenu:'](makeMenu().handle);
    if (app.documentHTML === null && !strip) {
      const indicator = macMenuDot(button, {object, cls, text, rectangle}, [36.0, 20.0, 6.0, 6.0]);
      app.setUpdateAttention = item => indicator.update(item);
      app.setUpdateAttention(null);
      content.void['addSubview:'](button.handle);
    }
    const tracking = object(object(cls('NSTrackingArea').ptr.alloc()).ptr['initWithRect:options:owner:userInfo:'](
      rectangle(0, 0, 0, 0), 641n, delegate.handle, null)); // enter/exit, always active, visible bounds
    content.void['addTrackingArea:'](tracking.handle);
    const menuBar = object(cls('NSMenu').ptr.new());
    const appMenuItem = object(cls('NSMenuItem').ptr.new());
    appMenuItem.void['setSubmenu:'](makeMenu().handle);
    documentMenu.bindApplicationMenu(appMenuItem);
    menuBar.void['addItem:'](appMenuItem.handle);
    // A nil target lets AppKit route editing to WebKit's focused field,
    // including its secure password editor and normal menu validation.
    const editMenu = object(object(cls('NSMenu').ptr.alloc()).ptr['initWithTitle:'](text('Edit')));
    for (const [title, action, key, modifiers] of [
      ['Undo', 'undo:', 'z', 1n << 20n],
      ['Redo', 'redo:', 'z', (1n << 20n) | (1n << 17n)],
      ['Cut', 'cut:', 'x', 1n << 20n],
      ['Copy', 'copy:', 'c', 1n << 20n],
      ['Paste', 'paste:', 'v', 1n << 20n],
      ['Select All', 'selectAll:', 'a', 1n << 20n],
    ]) {
      const item = object(object(cls('NSMenuItem').ptr.alloc()).ptr['initWithTitle:action:keyEquivalent:'](
        text(title), sel(action), text(key)));
      item.void['setKeyEquivalentModifierMask:'](modifiers);
      editMenu.void['addItem:'](item.handle);
    }
    const editItem = object(cls('NSMenuItem').ptr.new());
    editItem.void['setSubmenu:'](editMenu.handle);
    menuBar.void['addItem:'](editItem.handle);
    // Optional app-adapter menus appended after the framework's app and Edit menus.
    this.installMenuBar?.(app, {menuBar, web, window, content, object, cls, text, sel, subclass});
    application.void['setMainMenu:'](menuBar.handle);
    window.void['setDelegate:'](delegate.handle);
    syncMenus();
    installMacDockHost(app, window, {rectangle, rectangleType, object, cls});
    app.dockGuest = installMacDock(app, window, {rectangle, rectangleType, save:saveFrame,
      chrome:docked => app.evaluate(`window.nicotineToolbar?.setDocked(${docked}); document.documentElement.classList.toggle('nicotine-docked', ${docked});`)});
    if (app.visibleOnOpen === false || app.dockGuest?.startupPending) window.void['orderOut:'](null);
    else if (app.activateOnOpen === false) app.showWithoutActivation();
    else {
      window.void['makeKeyAndOrderFront:'](null);
      application.void['activateIgnoringOtherApps:'](true);
    }
    if (app.engineTest) web.ptr['loadHTMLString:baseURL:'](text(app.engineHTML), cls('NSURL').ptr['URLWithString:'](text(app.homeURL)));
    else navigateHome();
    if (app.state.fullscreen && !app.engineTest) window.void['toggleFullScreen:'](null);
    let sessionTimer = null;
    app.dispose = () => {
      if (disposed) return;
      (app.logDiagnostic || app.parent?.logDiagnostic)?.('window-dispose', {title: app.title});
      disposed = true;
      delete app.setUpdateAttention;
      app.onDockShutdown?.();
      app.dockGuest?.close();
      app.dockNative?.close();
      documentMenu?.close();
      app.closeWindowGeometry();
      if (sessionTimer) object(sessionTimer).void.invalidate();
      inactiveHover?.close();
      web.void['setNavigationDelegate:'](null);
      // Closing an NSWindow does not destroy an explicitly allocated WKWebView.
      // Disconnect the bridge and release the page instead of navigating it to
      // another document, which leaves a WebKit process alive on every retry.
      scripts.void['removeScriptMessageHandlerForName:'](text(app.engineTest ? 'capabilities' : 'windowAction'));
      scripts.void.removeAllUserScripts();
      web.void.stopLoading();
      web.void.removeFromSuperview();
      web.void.release();
      if (header) {
        object(headerConfiguration.ptr.userContentController()).void['removeScriptMessageHandlerForName:'](text('windowAction'));
        header.void.stopLoading();
        header.void.removeFromSuperview();
        header.void.release();
        headerConfiguration.void.release();
      }
      object(script).void.release();
      configuration.void.release();
      window.void['setDelegate:'](null);
      window.void.close();
      window.void.release(); // setReleasedWhenClosed:false makes this our ownership.
      barHoverOwner?.void.release();
      app.window = null;
      const sessionIndex = this.sessionViews.indexOf(app);
      if (sessionIndex >= 0) this.sessionViews.splice(sessionIndex, 1);
      lease.release();
      if (pool) objc.void.objc_autoreleasePoolPop(pool);
    };
    app.nativeCallbacks = callbacks;
    if (app.sessionMode || app.reloadMonitor || app.dockGuest || app.dockNative) {
      sessionTimer = cls('NSTimer').ptr['scheduledTimerWithTimeInterval:target:selector:userInfo:repeats:'](app.dockGuest || app.dockNative ? 0.1 : 0.4, delegate.handle, sel('sessionTick:'), null, true);
    }
    if (app.sessionMode) {
      this.sessionViews.push(app);
      return;
    }
    application.void.run();
    app.dispose();
  }
}
