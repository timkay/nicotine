import { IOSWindowAdapter } from './window.js';
import { createDrawing } from './drawing.js';

// Shared native canvas host. Application draw(), click() and tick() methods
// remain independent of UIKit, as on the desktop and Android adapters.
export class IOSBasicAdapter extends IOSWindowAdapter {
  startupSupported = false;

  createDrawing(app) { return createDrawing(app, this.ui); }

  createController() {
    const ui = this.ui;
    const type = ui.subclass('UIViewController', 'CanvasController', type => {
      ui.method(type, 'performMenuCommand:', 'void', [null], 'v@:@', (_self, _cmd, command) => {
        if (this.disposed) return;
        const key = ui.text(ui.object(command).ptr.propertyList());
        // A cached command from an earlier menu/context must never act on the
        // new application, even though the responder selector is the same.
        this.menuCommands?.get(key)?.();
      });
    });
    return ui.own(type.ptr.new());
  }

  darkAppearance() {
    return this.controller && this.ui.object(this.controller.ptr.traitCollection()).i64.userInterfaceStyle() === 2n;
  }

  runBasic(app) {
    const ui = this.ui;
    const actions = this.accessibilityActions?.(app) || [];
    if (app.privacyPolicyURL) actions.push({label:'Privacy Policy', run:() => app.openPrivacyPolicy()});
    const perform = action => {
      action.run();
      app.requestDraw();
      app.rescheduleTick();
      return 1;
    };
    const viewType = ui.subclass('UIView', 'Canvas', type => {
      actions.forEach((action, index) => {
        ui.method(type, 'appAction' + index + ':', 'u8', [null], 'B@:@', () => perform(action));
      });
      if (actions.length) ui.method(type, 'accessibilityActivate', 'u8', [], 'B@:', () => perform(actions[0]));
      ui.method(type, 'drawRect:', 'void', [ui.rectangle(0.0, 0.0, 0.0, 0.0)], 'v@:{CGRect={CGPoint=dd}{CGSize=dd}}',
        self => {
          const bounds = new Float64Array(ui.rect(ui.object(self)));
          app.draw(ui.library.ptr.UIGraphicsGetCurrentContext(), bounds[2], bounds[3]);
        });
      ui.method(type, 'touchesEnded:withEvent:', 'void', [null, null], 'v@:@@',
        (self, _cmd, touches) => {
          const touch = ui.object(ui.object(touches).ptr.anyObject());
          const location = touch['locationInView:'].returns(['f64', 'f64'])(self);
          const point = new Float64Array(location);
          app.click(point[0], point[1]);
        });
    });
    this.view = ui.own(ui.object(viewType.ptr.alloc()).ptr['initWithFrame:'](ui.rectangle(0.0, 0.0, 0.0, 0.0)));
    this.view.void['setOpaque:'](Native.u8(0));
    this.view.void['setContentMode:'](3n); // Redraw when safe-area bounds change.
    this.view.void['setAccessibilityLabel:'](ui.string(app.title));
    if (actions.length) {
      this.view.void['setIsAccessibilityElement:'](Native.u8(1));
      const nativeActions = actions.map((action, index) => ui.own(
        ui.object(ui.klass('UIAccessibilityCustomAction').ptr.alloc()).ptr['initWithName:target:selector:'](
          ui.string(action.label), this.view.handle, ui.selector('appAction' + index + ':'))));
      this.view.void['setAccessibilityCustomActions:'](ui.array(nativeActions));
    }
    app.topmostSupported = false;
    app.requestDraw = () => {
      if (this.disposed) return;
      const background = app.theme.background;
      if (background !== this.background) {
        this.background = background;
        ui.object(this.controller.ptr.view()).void['setBackgroundColor:'](
          ui.klass('UIColor').ptr['colorWithRed:green:blue:alpha:'](...app.rgba(background)));
      }
      const value = this.accessibilityValue?.(app);
      if (value !== undefined && value !== this.accessibleValue) {
        this.accessibleValue = value;
        this.view.void['setAccessibilityValue:'](ui.string(value));
      }
      this.view.void.setNeedsDisplay();
    };
    app.rescheduleTick = () => {
      this.stopAppTick?.();
      this.stopAppTick = this.watch(() => { app.tick(); app.pollReload(); }, () => app.tickDelay());
    };
    this.mount(this.view);
    if (this.showsMenuButton) {
      this.installMenu(actions, perform);
      app.refreshUpdateMenu = () => this.refreshMenu(app, perform);
      app.setUpdateAttention = item => {
        this.updateDot?.void['setHidden:'](Native.u8(item?.attention ? 0 : 1));
        this.menuButton?.void['setAccessibilityLabel:'](ui.string(item?.attention ? 'Application menu — ' + item.label : 'Application menu'));
      };
    }
    app.rescheduleTick();
    return new Promise(resolve => { this.closed = resolve; });
  }

  installMenu(actions, perform) {
    const ui = this.ui;
    this.menuButton = ui.create('UIButton');
    this.menuButton.void['setImage:forState:'](ui.klass('UIImage').ptr['systemImageNamed:'](ui.string('line.3.horizontal')), 0n);
    this.menuButton.void['setAccessibilityLabel:'](ui.string('Application menu'));
    this.menuButton.void['setShowsMenuAsPrimaryAction:'](Native.u8(1));
    this.menuButton.void['setTranslatesAutoresizingMaskIntoConstraints:'](Native.u8(0));
    const root = ui.object(this.controller.ptr.view()), safe = ui.object(root.ptr.safeAreaLayoutGuide());
    root.void['addSubview:'](this.menuButton.handle);
    ui.constrain(ui.object(this.menuButton.ptr.topAnchor()), ui.object(safe.ptr.topAnchor()), 8.0);
    ui.constrain(ui.object(this.menuButton.ptr.trailingAnchor()), ui.object(safe.ptr.trailingAnchor()), -8.0);
    ui.height(this.menuButton, 44.0);
    ui.object(ui.object(this.menuButton.ptr.widthAnchor()).ptr['constraintEqualToConstant:'](44.0)).void['setActive:'](Native.u8(1));
    this.updateDot = ui.object(ui.klass('CALayer').ptr.layer());
    this.updateDot.void['setFrame:'](ui.rectangle(31.0, 31.0, 6.0, 6.0));
    this.updateDot.void['setCornerRadius:'](3.0);
    const amber = ui.object(ui.klass('UIColor').ptr['colorWithRed:green:blue:alpha:'](0.8470588235, 0.5411764706, 0.0, 1.0));
    this.updateDot.void['setBackgroundColor:'](amber.ptr.CGColor());
    this.updateDot.void['setHidden:'](Native.u8(1));
    ui.object(this.menuButton.ptr.layer()).void['addSublayer:'](this.updateDot.handle);
    this.setMenuActions(actions, perform);
  }

  refreshMenu(app, perform) {
    const actions = this.accessibilityActions?.(app) || [];
    if (app.privacyPolicyURL) actions.push({label:'Privacy Policy', run:() => app.openPrivacyPolicy()});
    const update = app.updateMenuItems.find(item => item.id === 'updates');
    if (update && !actions.some(action => action.label === update.label))
      actions.push({label:update.label, run:() => app.updateAction('updates')});
    this.setMenuActions(actions, perform);
  }

  setMenuActions(actions, perform) {
    const ui = this.ui;
    // UIKit caches displayed menu elements. Commands retain selectors rather
    // than copied JavaScript blocks, so cached menus cannot retain an app engine.
    const token = ui.text(ui.object(ui.klass('NSUUID').ptr.UUID()).ptr.UUIDString());
    this.menuCommands = new Map();
    const nativeActions = actions.map((action, index) => {
      const key = token + ':' + index;
      this.menuCommands.set(key, () => perform(action));
      return ui.klass('UICommand').ptr['commandWithTitle:image:action:propertyList:'](
        ui.string(action.label), null, ui.selector('performMenuCommand:'), ui.string(key));
    });
    const menu = ui.klass('UIMenu').ptr['menuWithTitle:children:'](ui.string(''), ui.array(nativeActions));
    this.menuButton.void['setMenu:'](menu);
  }

  close() {
    if (this.disposed) return;
    this.menuCommands?.clear();
    this.menuButton?.void['setMenu:'](null);
    this.menuButton?.void.removeFromSuperview();
    this.view?.void.removeFromSuperview();
    super.close();
  }
}
