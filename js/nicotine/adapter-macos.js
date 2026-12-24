import { recoverMacWindow } from './window-visibility-macos.js';
import { showThemeDialog } from './theme/dialog-macos.js';
import { showError } from './error-macos.js';
import { setApplicationIcon } from './icon-macos.js';
import { Adapter } from './adapter.js';
import { createDrawing } from './drawing-macos.js';
import { configureStartup } from './startup-macos.js';

export class MacAdapter extends Adapter {
  showError(error) { showError(error); }

  createDrawing(app) { return createDrawing(app); }

  darkAppearance() {
    const objc = Native.library('/usr/lib/libobjc.A.dylib');
    const cls = name => Native.objc(objc.ptr.objc_getClass(name));
    const text = value => cls('NSString').ptr['stringWithUTF8String:'](value);
    const defaults = Native.objc(cls('NSUserDefaults').ptr.standardUserDefaults());
    const domain = defaults.ptr['persistentDomainForName:'](text('NSGlobalDomain'));
    if (Native.isNull(domain)) return false;
    const style = Native.objc(domain).ptr['objectForKey:'](text('AppleInterfaceStyle'));
    return !Native.isNull(style) && Native.objc(style).str.UTF8String() === 'Dark';
  }

  runBasic(app) {
    const {objcClass, string, pointType, rectangleType, rectangle} = app.drawing.cocoa;
    const pool = native.ptr.objc_autoreleasePoolPush();
    const rectValues = (buffer) => Array.from(new Float64Array(buffer));
    const application = Native.objc(objcClass('NSApplication').ptr.sharedApplication());
    application['setActivationPolicy:'](0n);
    setApplicationIcon();
    // The suite is app-owned. Self-tests read it but never write user settings.
    const preferences = Native.objc(
      Native.objc(objcClass('NSUserDefaults').ptr.alloc()).ptr['initWithSuiteName:'](
        string(app.preferences.suite),
      ),
    );
    const windowClass = native.ptr.objc_allocateClassPair(
      native.ptr.objc_getClass('NSWindow'),
      app.preferences.windowClass,
      0n,
    );
    const viewClass = native.ptr.objc_allocateClassPair(
      native.ptr.objc_getClass('NSView'),
      app.preferences.viewClass,
      0n,
    );
    app.check(!Native.isNull(windowClass) && !Native.isNull(viewClass), 'Cocoa classes');
    // The runtime pins these callbacks. AppKit only invokes them on this thread.
    function method(target, name, result, parameters, encoding, handler) {
      const callback = Native.callback.returns(result)(
        null, null, ...parameters,
        app.guarded(handler, result === 'void' ? undefined : 0),
      );
      app.check(native.u8.class_addMethod(target, native.ptr.sel_registerName(name), callback, encoding), name);
    }
    function booleanMethod(target, name, handler) {
      const selector = native.ptr.sel_registerName(name);
      const inherited = native.ptr.class_getInstanceMethod(target, selector);
      const encoding = native.str.method_getTypeEncoding(inherited);
      // Ignore incoming arguments; BOOL uses the low byte of the integer result.
      const implementation = Native.callback.i32(handler);
      app.check(native.u8.class_addMethod(target, selector, implementation, encoding), name);
    }
    booleanMethod(windowClass, 'canBecomeKeyWindow', () => true);
    booleanMethod(windowClass, 'canBecomeMainWindow', () => true);
    booleanMethod(viewClass, 'isFlipped', () => true);
    booleanMethod(viewClass, 'acceptsFirstResponder', () => true);
    // Deliver the activating mouse-down too, so the first press can drag.
    booleanMethod(viewClass, 'acceptsFirstMouse:', () => true);
    let window,
      view,
      textField,
      closed = false,
      pressed = null;
    const mouse = objcClass('NSEvent');
    const graphicsClass = objcClass('NSGraphicsContext');
    const contextSelector = native.ptr.sel_registerName('CGContext');
    function mousePosition() {
      return rectValues(mouse.mouseLocation.returns(pointType)());
    }
    function frame() {
      return rectValues(window.frame.returns(rectangleType)());
    }
    const cursorClass = objcClass('NSCursor');
    const arrowCursor = Native.objc(cursorClass.ptr.arrowCursor());
    const textCursor = Native.objc(cursorClass.ptr.IBeamCursor());
    const resizeSelector = native.ptr.sel_registerName('frameResizeCursorFromPosition:inDirections:');
    const modernResizeCursors = cursorClass.u8['respondsToSelector:'](resizeSelector);
    // NSCursorFrameResizePosition is a bit mask. rimSector proceeds clockwise
    // from the right edge in our flipped view coordinates.
    const top = 1n, left = 2n, bottom = 4n, right = 8n;
    const resizePositions = [right, bottom | right, bottom, bottom | left,
      left, top | left, top, top | right];
    const resizeCursors = resizePositions.map((position, sector) => Native.objc(
      modernResizeCursors
        ? cursorClass.ptr['frameResizeCursorFromPosition:inDirections:'](position, 3n) // inward + outward
        : sector === 2 || sector === 6
          ? cursorClass.ptr.resizeUpDownCursor()
          : cursorClass.ptr.resizeLeftRightCursor(),
    ));
    function updateResizeCursor() {
      if (!window || closed) return;
      const [mouseX, mouseY] = mousePosition();
      const [x, y, width, height] = frame();
      const localX = mouseX - x, localY = height - (mouseY - y);
      if (!pressed && textField && app.isTextEditing()) {
        const [tx, ty, tw, th] = rectValues(textField.frame.returns(rectangleType)());
        if (localX >= tx && localX < tx + tw && localY >= ty && localY < ty + th) {
          textCursor.void.set();
          return;
        }
      }
      // Keep the selected cursor steady throughout a resize gesture.
      const sector = pressed?.resizing ? pressed.sector
        : app.rimSector(localX, localY, width, height);
      (sector < 0 ? arrowCursor : resizeCursors[sector]).void.set();
    }
    method(viewClass, 'cursorUpdate:', 'void', [null], 'v@:@', updateResizeCursor);
    method(viewClass, 'mouseMoved:', 'void', [null], 'v@:@', updateResizeCursor);
    method(viewClass, 'mouseEntered:', 'void', [null], 'v@:@', updateResizeCursor);
    method(viewClass, 'mouseExited:', 'void', [null], 'v@:@', () => {
      if (!pressed) arrowCursor.void.set();
    });

    function positionTextField() {
      if (!textField || !view) return;
      const bounds = rectValues(view.bounds.returns(rectangleType)());
      const size = Math.min(bounds[2], bounds[3]), scale = size / 250.0;
      textField.void['setFrame:'](rectangle(
        (bounds[2] - size) / 2.0 + 42.0 * scale,
        (bounds[3] - size) / 2.0 + 119.0 * scale,
        166.0 * scale,
        28.0 * scale,
      ));
    }
    method(viewClass, 'acceptText:', 'void', [null], 'v@:@', () => app.acceptText());
    method(viewClass, 'controlTextDidChange:', 'void', [null], 'v@:@', () => {
      if (textField) {
        const value = textField.ptr.stringValue();
        app.state.edit = Native.isNull(value) ? '' : Native.objc(value).str.UTF8String() || '';
      }
      app.requestDraw();
    });
    // NSTextField delegates command handling here, while AppKit handles the
    // normal character editing and selection behavior.
    method(viewClass, 'control:textView:doCommandBySelector:', 'i32', [null, null, null], 'B@:@@:',
      (_, selector, control, textView, command) => {
        const name = native.str.sel_getName(command);
        if (name === 'cancelOperation:') {
          app.cancelText();
          return 1;
        }
        if (name === 'insertNewline:' || name === 'insertNewlineIgnoringFieldEditor:') {
          app.acceptText();
          return 1;
        }
        return 0;
      });
    function saveGeometry() {
      if (app.selfTest) return;
      app.recordWindowGeometry(frame());
      preferences.void['setObject:forKey:'](
        native.ptr.NSStringFromRect(Native.struct(rectangleType, window.frame.returns(rectangleType)())),
        string('frame'),
      );
      // Flush the suite immediately so a downloaded app that exits right
      // after closing cannot lose its most recent frame.
      preferences.u8.synchronize();
    }
    method(viewClass, 'drawRect:', 'void', [rectangle(0.0, 0.0, 0.0, 0.0)], 'v@:{CGRect={CGPoint=dd}{CGSize=dd}}', () => {
      const bounds = rectValues(view.bounds.returns(rectangleType)());
      positionTextField();
      // The current graphics object is borrowed and can change each frame.
      // Pass it to one cached message thunk instead of binding a new receiver.
      const graphics = graphicsClass.ptr.currentContext();
      app.draw(native.ptr.objc_msgSend(graphics, contextSelector), bounds[2], bounds[3]);
    });
    method(viewClass, 'mouseDown:', 'void', [null], 'v@:@', () => {
      const position = mousePosition();
      const bounds = frame();
      const localX = position[0] - bounds[0];
      const localY = bounds[3] - (position[1] - bounds[1]);
      const sector = app.rimSector(localX, localY, bounds[2], bounds[3]);
      pressed = {
        position,
        bounds,
        localX,
        localY,
        dragged: false,
        sector,
        resizing: sector >= 0,
      };
    });
    method(viewClass, 'mouseDragged:', 'void', [null], 'v@:@', () => {
      if (!pressed) return;
      const position = mousePosition();
      const dx = position[0] - pressed.position[0],
        dy = position[1] - pressed.position[1];
      if (!pressed.dragged && Math.hypot(dx, dy) < 5) return;
      pressed.dragged = true;
      let [x, y, w, h] = pressed.bounds;
      if (pressed.resizing) {
        const centerX = x + w / 2,
          centerY = y + h / 2;
        const originalRadius = Math.hypot(pressed.position[0] - centerX, pressed.position[1] - centerY);
        const radius = Math.hypot(position[0] - centerX, position[1] - centerY);
        w = Math.max(180, Math.min(2048, w + 2 * (radius - originalRadius)));
        h = w;
        x = centerX - w / 2;
        y = centerY - h / 2;
      } else {
        x += dx;
        y += dy;
      }
      window.void['setFrame:display:'](rectangle(x, y, w, h), Native.u8(1));
    });
    method(viewClass, 'mouseUp:', 'void', [null], 'v@:@', () => {
      if (pressed && !pressed.dragged && !pressed.resizing) app.click(pressed.localX, pressed.localY);
      pressed = null;
      updateResizeCursor();
      saveGeometry();
    });
    method(viewClass, 'keyDown:', 'void', [null], 'v@:@', (_, selector, event) => {
      const characters = Native.objc(Native.objc(event).ptr.charactersIgnoringModifiers());
      const value = characters.str.UTF8String();
      if (app.isTextEditing() && value) app.textInput(value);
      else if (value) app.key(value.charCodeAt(0));
      else {
        const keyCode = Number(Native.objc(event).u16.keyCode());
        app.key(keyCode === 53 ? 27 : keyCode === 36 ? 13 : keyCode === 51 ? 8 : keyCode);
      }
    });
    method(viewClass, 'windowDidMove:', 'void', [null], 'v@:@', saveGeometry);
    method(viewClass, 'windowDidResize:', 'void', [null], 'v@:@', saveGeometry);
    method(viewClass, 'windowWillClose:', 'void', [null], 'v@:@', () => {
      closed = true;
      saveGeometry();
    });
    if (app.dismissOnBlur) {
      let focused = false;
      method(viewClass, 'windowDidBecomeKey:', 'void', [null], 'v@:@', () => { focused = true; });
      method(viewClass, 'windowDidResignKey:', 'void', [null], 'v@:@', () => { if (focused) app.quit(); });
    }
    native.void.objc_registerClassPair(windowClass);
    native.void.objc_registerClassPair(viewClass);
    // AppKit owns the outer resize edges, including their cursors while this
    // app is inactive. Borderless (0) alone only permits our active-app custom
    // dragging; it does not advertise native window resizing to the system.
    const resizable = 8n;
    const windowPointer = Native.objc(Native.objc(windowClass).ptr.alloc()).ptr[
      'initWithContentRect:styleMask:backing:defer:'
    ](rectangle(0, 0, 360, 360), resizable, 2n, Native.u8(0));
    app.check(!Native.isNull(windowPointer), 'Cocoa window');
    app.window = windowPointer;
    window = Native.objc(windowPointer);
    window.void['setContentMinSize:'](Native.struct(pointType, new Float64Array([180, 180]).buffer));
    app.minimize = () => window.void['miniaturize:'](null);
    app.isMinimized = () => Boolean(window.u8.isMiniaturized());
    app.raise = () => {
      window.void['deminiaturize:'](null);
      recoverMacWindow(window);
      window.void['makeKeyAndOrderFront:'](null);
      application.void['activateIgnoringOtherApps:'](Native.u8(1));
    };
    app.showThemeDialog = (settings, select, edit) => showThemeDialog(app.drawing.cocoa, settings, select, edit);
    window.void['setReleasedWhenClosed:'](Native.u8(0));
    window.void['setOpaque:'](Native.u8(0));
    window.void['setBackgroundColor:'](objcClass('NSColor').ptr.clearColor());
    // Borderless AppKit windows otherwise pass clear pixels through to apps
    // underneath. An app can choose a rectangular input area independently
    // of the transparent artwork it draws.
    if (app.fullWindowInput) window.void['setIgnoresMouseEvents:'](Native.u8(0));
    window.void['setTitle:'](string(app.windowTitle ?? app.title));
    window.void.center();
    const savedFrame = preferences.ptr['stringForKey:'](string('frame'));
    if (!Native.isNull(savedFrame)) {
      const restored = rectValues(native.NSRectFromString.returns(rectangleType)(savedFrame));
      const screen = Native.objc(objcClass('NSScreen').ptr.mainScreen());
      const available = rectValues(screen.visibleFrame.returns(rectangleType)());
      const fitted = app.fitGeometry(restored, available);
      if (fitted) window.void['setFrame:display:'](rectangle(...fitted), Native.u8(0));
    }
    if (!app.selfTest) {
      const screen = Native.objc(window.ptr.screen());
      const available = rectValues(screen.visibleFrame.returns(rectangleType)());
      window.void['setFrame:display:'](rectangle(...app.placeWindow(frame(), available, true)), Native.u8(0));
    }
    const viewPointer = Native.objc(Native.objc(viewClass).ptr.alloc()).ptr['initWithFrame:'](
      rectangle(0, 0, ...frame().slice(2)),
    );
    view = Native.objc(viewPointer);
    view.void['setAutoresizingMask:'](18n); // width and height sizable
    window.void['setContentView:'](viewPointer);
    // VisibleRect follows resizes. CursorUpdate cannot use ActiveAlways, so
    // inactive-window mouse tracking uses a separate area from cursor updates.
    const visibleRect = 0x200n, activeAlways = 0x80n, activeInApp = 0x40n;
    const mouseEnteredAndExited = 0x01n, mouseMoved = 0x02n, cursorUpdate = 0x04n;
    for (const options of [visibleRect | activeAlways | mouseEnteredAndExited | mouseMoved,
      visibleRect | activeInApp | cursorUpdate]) {
      const trackingPointer = Native.objc(objcClass('NSTrackingArea').ptr.alloc()).ptr[
        'initWithRect:options:owner:userInfo:'
      ](rectangle(0, 0, 0, 0), options, viewPointer, null);
      view.void['addTrackingArea:'](trackingPointer);
      Native.objc(trackingPointer).void.release(); // The view owns the area.
    }
    window.void['setAcceptsMouseMovedEvents:'](Native.u8(1));
    const textFieldPointer = Native.objc(objcClass('NSTextField').ptr.alloc()).ptr['initWithFrame:'](
      rectangle(42, 119, 166, 28),
    );
    textField = Native.objc(textFieldPointer);
    textField.void['setPlaceholderString:'](string('type a host name'));
    textField.void['setTarget:'](viewPointer);
    textField.void['setAction:'](native.ptr.sel_registerName('acceptText:'));
    textField.void['setDelegate:'](viewPointer);
    textField.void['setHidden:'](Native.u8(1));
    view.void['addSubview:'](textFieldPointer);
    // The view retains its subview; release the construction reference.
    textField.void.release();
    positionTextField();
    app.nativeTextInput = true;
    app.openTextEditor = () => {
      if (!textField) return;
      textField.void['setStringValue:'](string(app.state.edit));
      positionTextField();
      textField.void['setHidden:'](Native.u8(0));
      window['makeFirstResponder:'](textFieldPointer);
      app.requestDraw();
    };
    app.closeTextEditor = () => {
      if (!textField) return;
      textField.void['setHidden:'](Native.u8(1));
      window['makeFirstResponder:'](viewPointer);
    };
    window.void['setDelegate:'](viewPointer);
    window['makeFirstResponder:'](viewPointer);
    app.quit = () => {
      if (!closed) window.void.close();
    };
    app.requestDraw = () => view.void['setNeedsDisplay:'](Native.u8(1));
    app.state.topmost = !!app.alwaysOnTop || !!preferences.u8['boolForKey:'](string('alwaysOnTop'));
    configureStartup(app, app.id);
    app.setTopmost = (value) => {
      window.void['setLevel:'](value ? 3n : 0n);
      if (!app.selfTest) preferences.void['setBool:forKey:'](Native.u8(Number(value)), string('alwaysOnTop'));
    };
    window.void['setLevel:'](app.state.topmost ? 3n : 0n);
    const dates = objcClass('NSDate');
    const runLoopMode = string('kCFRunLoopDefaultMode');
    try {
      window.void['makeKeyAndOrderFront:'](null);
      application.void.finishLaunching();
      application.void['activateIgnoringOtherApps:'](Native.u8(1));
      let nextTick;
      app.rescheduleTick = () => {
        nextTick = performance.now() + app.reloadDelay(app.tickDelay());
      };
      app.rescheduleTick();
      while (!closed) {
        const iterationPool = native.ptr.objc_autoreleasePoolPush();
        try {
          const wait = Math.max(0, nextTick - performance.now()) / 1000;
          const deadline = Number.isFinite(wait)
            ? dates.ptr['dateWithTimeIntervalSinceNow:'](Native.f64(wait))
            : dates.ptr.distantFuture();
          const event = application.ptr['nextEventMatchingMask:untilDate:inMode:dequeue:'](
            0xffffffffffffffffn,
            deadline,
            runLoopMode,
            Native.u8(1),
          );
          if (!Native.isNull(event)) application.void['sendEvent:'](event);
          if (!closed) {
            app.pollReload();
            if (!closed && performance.now() >= nextTick) {
              app.tick();
              app.rescheduleTick();
            }
            application.void.updateWindows();
          }
          if (app.callbackFailure) app.quit();
        } finally {
          native.void.objc_autoreleasePoolPop(iterationPool);
        }
      }
    } finally {
      window.void['setDelegate:'](null);
      window.void['orderOut:'](null);
      window.void.release();
      app.window = null;
      view.void.release();
      preferences.void.release();
      native.void.objc_autoreleasePoolPop(pool);
    }
  }
}
