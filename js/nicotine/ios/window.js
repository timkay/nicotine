import { errorDescription, errorMessage } from '../error-description.js';
import { UIKit } from './objc.js';

// UIKit owns the event loop. Application policy and native delegates remain
// readable JavaScript; the executable only opens the bundled engine.
export class IOSWindowAdapter {
  constructor() {
    this.ui = new UIKit(error => this.showError(error));
    this.host = this.ui.host;
    this.active = true;
    this.timers = new Set();
  }

  startWindow(app) {
    if (!app.prepareArguments()) { app.cancelLaunch?.(); return; }
    this.app = app;
    app.beginLaunch();
    app.reloadEnabled = false;
    app.windowCapabilities = {alwaysOnTop: false, restorePosition: false,
      limitation: 'iOS manages window placement, suspension and application launch.'};
    app.save = () => {};
    app.beginDrag = app.beginResize = app.resizeWindow = () => {};
    app.quit = () => this.quit();
    const ui = this.ui;
    this.commonModes = ui.constant('kCFRunLoopCommonModes');
    this.host = ui.host;
    this.lifecycleCallback = Native.callback.returns('i32')(0, event => {
      try {
        if (event === 1) {
          this.active = ui.object(this.host.ptr.scene()).i64.activationState() === 0n;
          this.connect(this.host.ptr.scene());
        } else if (event === 2) {
          this.active = false; this.pause?.(); this.schedule();
        } else if (event === 3) {
          this.active = true; this.resume?.(); this.fireTimers(); this.app.tick?.();
        } else if (event === 4) this.shutdown();
        else if (event === 5) ui.idle();
        else if (event === 6) {
          this.window?.void['setWindowScene:'](this.host.ptr.scene());
          this.active = ui.object(this.host.ptr.scene()).i64.activationState() === 0n;
          if (this.active) { this.window?.void.makeKeyAndVisible(); this.resume?.(); }
          this.schedule();
        }
        return 1;
      } catch (error) { console.error(errorDescription(error)); return 0; }
    });
    this.host.void['attachLifecycle:'](this.lifecycleCallback);
    return 0;
  }

  openBundle(path) {
    if (!this.host.u8['openBundle:'](this.ui.string(path)))
      throw Error(this.ui.text(this.host.ptr.lastError()));
  }
  returnToLauncher() { this.openBundle(this.ui.text(this.host.ptr.homeBundle())); }
  get hosted() {
    const directory = nicotine.directory();
    const metadata = directory.components?.[(directory.entry || '').replace(/[^/]*$/, 'resource.json')];
    return !!metadata?.identifier && metadata.identifier !== this.ui.text(this.host.ptr.homeIdentifier());
  }

  shutdown() {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    this.close();
    this.reopen?.void.removeFromSuperview();
    this.backButton?.void.removeFromSuperview();
    if (this.window) {
      this.host.void['setWindow:'](null);
      this.window.void['setHidden:'](Native.u8(1));
      this.window.void['setRootViewController:'](null);
      this.window.void['setWindowScene:'](null);
    }
    this.ui.idle();
  }

  connect(scene) {
    const ui = this.ui;
    this.window = ui.own(ui.object(ui.klass('UIWindow').ptr.alloc()).ptr['initWithWindowScene:'](scene));
    this.controller = this.createController();
    ui.object(this.controller.ptr.view()).void['setBackgroundColor:'](ui.klass('UIColor').ptr.systemBackgroundColor());
    this.window.void['setRootViewController:'](this.controller.handle);
    this.host.void['setWindow:'](this.window.handle);
    this.window.void.makeKeyAndVisible();
    this.startSession();
  }

  startSession() {
    this.disposed = false;
    this.sessionStart = this.ui.owned.length;
    if (this.hosted) this.installBackButton();
    const pending = this.app.run();
    pending?.catch?.(error => this.showError(error));
    if (!this.disposed) this.watch(() => { this.app.pollLaunchSuccess(); this.app.updates?.poll(); }, 1000);
  }

  createController() { return this.ui.create('UIViewController'); }

  mount(view, keyboard = false) {
    const ui = this.ui, root = ui.object(this.controller.ptr.view());
    const safe = ui.object(root.ptr.safeAreaLayoutGuide());
    view.void['setTranslatesAutoresizingMaskIntoConstraints:'](Native.u8(0));
    root.void['addSubview:'](view.handle);
    for (const edge of ['top', 'leading', 'trailing'])
      ui.constrain(ui.object(view.ptr[edge + 'Anchor']()), ui.object(safe.ptr[edge + 'Anchor']()), edge === 'top' && this.hosted ? 36.0 : 0.0);
    const bottom = keyboard ? ui.object(root.ptr.keyboardLayoutGuide()) : safe;
    ui.constrain(ui.object(view.ptr.bottomAnchor()), ui.object(bottom.ptr[keyboard ? 'topAnchor' : 'bottomAnchor']()));
  }

  watch(callback, delay = 1000) {
    const timer = {callback, delay, next: Date.now()};
    this.timers.add(timer);
    this.schedule();
    return () => { this.timers.delete(timer); this.schedule(); };
  }

  fireTimers() {
    if (!this.active || this.disposed) return;
    const now = Date.now();
    for (const timer of this.timers) {
      if (timer.next > now) continue;
      try { timer.callback(); } catch (error) { this.showError(error); }
      const delay = typeof timer.delay === 'function' ? timer.delay() : timer.delay;
      timer.next = now + Math.max(1, delay);
    }
    this.schedule();
  }

  schedule() {
    this.timer?.void.invalidate();
    this.timer = null;
    const next = Math.min(...[...this.timers].map(timer => timer.next));
    if (!this.active || this.disposed || !Number.isFinite(next)) return;
    const ui = this.ui;
    if (!this.timerTarget) {
      const type = ui.subclass('NSObject', 'Timer', type => {
        ui.method(type, 'fire:', 'void', [null], 'v@:@', () => this.fireTimers());
      });
      this.timerTarget = ui.own(type.ptr.new());
    }
    this.timer = ui.object(ui.klass('NSTimer').ptr['timerWithTimeInterval:target:selector:userInfo:repeats:'](
      Native.f64(Math.max(0.001, (next - Date.now()) / 1000.0)), this.timerTarget.handle,
      ui.selector('fire:'), null, Native.u8(0)));
    ui.object(ui.klass('NSRunLoop').ptr.mainRunLoop()).void['addTimer:forMode:'](
      this.timer.handle, this.commonModes);
  }

  close() {
    if (this.disposed) return;
    this.app?.updates?.close();
    this.app?.settingsWindow?.quit();
    this.disposed = true;
    this.timers.clear();
    this.schedule();
    if (this.controller && !Native.isNull(this.controller.ptr.presentedViewController()))
      this.controller.void['dismissViewControllerAnimated:completion:'](Native.u8(0), null);
    for (const block of this.alertBlocks || []) this.ui.releaseBlock(block);
    this.alertBlocks = null;
    this.timerTarget = null;
    if (this.sessionStart !== undefined) {
      const owned = this.ui.owned.splice(this.sessionStart);
      this.sessionStart = undefined;
      this.ui.deferred.push(() => {
        for (const object of owned.reverse()) object.void.release();
      });
    }
    this.closed?.();
  }

  quit() {
    if (this.hosted) { this.returnToLauncher(); return; }
    this.app?.finishLaunch(this.app.callbackFailure ? 1 : 0);
    this.close();
    if (!this.controller || this.reopen) return;
    const ui = this.ui;
    if (!this.reopenTarget) {
      const type = ui.subclass('NSObject', 'Reopen', type => {
        ui.method(type, 'open:', 'void', [null], 'v@:@', () => {
          this.reopen.void.removeFromSuperview();
          this.reopen = null;
          this.startSession();
        });
      });
      this.reopenTarget = ui.own(type.ptr.new());
    }
    this.reopen = ui.object(ui.klass('UIButton').ptr['buttonWithType:'](1n));
    this.reopen.void['setTitle:forState:'](ui.string('Open ' + this.app.title), 0n);
    this.reopen.void['addTarget:action:forControlEvents:'](this.reopenTarget.handle, ui.selector('open:'), 64n);
    this.reopen.void['setTranslatesAutoresizingMaskIntoConstraints:'](Native.u8(0));
    const root = ui.object(this.controller.ptr.view());
    root.void['addSubview:'](this.reopen.handle);
    for (const axis of ['centerX', 'centerY'])
      ui.constrain(ui.object(this.reopen.ptr[axis + 'Anchor']()), ui.object(root.ptr[axis + 'Anchor']()));
  }

  installBackButton() {
    const ui = this.ui;
    const target = ui.subclass('NSObject', 'LauncherBack', type => {
      ui.method(type, 'back:', 'void', [null], 'v@:@', () => this.returnToLauncher());
    });
    this.backTarget = ui.own(target.ptr.new());
    this.backButton = ui.create('UIButton');
    this.backButton.void['setTitle:forState:'](ui.string('‹ Launcher'), 0n);
    this.backButton.void['setAccessibilityLabel:'](ui.string('Back to Launcher'));
    this.backButton.void['addTarget:action:forControlEvents:'](this.backTarget.handle, ui.selector('back:'), 64n);
    this.backButton.void['setTranslatesAutoresizingMaskIntoConstraints:'](Native.u8(0));
    const root = ui.object(this.controller.ptr.view()), safe = ui.object(root.ptr.safeAreaLayoutGuide());
    root.void['addSubview:'](this.backButton.handle);
    ui.constrain(ui.object(this.backButton.ptr.topAnchor()), ui.object(safe.ptr.topAnchor()));
    ui.constrain(ui.object(this.backButton.ptr.leadingAnchor()), ui.object(safe.ptr.leadingAnchor()), 8.0);
    ui.height(this.backButton, 36.0);
  }

  alert(title, message, actions = []) {
    const ui = this.ui;
    if (!this.controller || !Native.isNull(this.controller.ptr.presentedViewController())) return;
    const alert = ui.object(ui.klass('UIAlertController').ptr['alertControllerWithTitle:message:preferredStyle:'](
      ui.string(title), ui.string(message), 1n));
    const blocks = [];
    for (const action of [...actions, {title: 'Close', style: 1n}]) {
      const block = ui.block('void', [null], () => {
        // UIKit dismisses the alert after this callback. Release backing block
        // storage at the next event-loop boundary, never during the invocation.
        for (const block of blocks) ui.releaseBlock(block);
        if (action.run) {
          // An action may open another modal. Run it after UIKit has removed
          // the current alert, rather than presenting during its dismissal.
          const completion = ui.block('void', [], () => {
            ui.releaseBlock(completion);
            action.run();
          });
          this.controller.void['dismissViewControllerAnimated:completion:'](Native.u8(0), completion.handle);
        }
      });
      blocks.push(block);
      const item = ui.object(ui.klass('UIAlertAction').ptr['actionWithTitle:style:handler:'](
        ui.string(action.title), action.style ?? 0n, block.handle));
      item.void['setEnabled:'](Native.u8(action.enabled === false ? 0 : 1));
      alert.void['addAction:'](item.handle);
    }
    this.alertBlocks = blocks;
    this.controller.void['presentViewController:animated:completion:'](alert.handle, Native.u8(1), null);
  }

  showError(error) {
    this.app?.failLaunch();
    console.error(errorDescription(error));
    this.alert(this.app?.title || 'Nicotine', errorMessage(error));
  }
}
