import { Window } from './window.js';
import { Key, normalizeKey } from './keys.js';
import { drawMenuCheckbox } from './menu.js';
import { standardMenuItems, standardMenuAction } from './menu-model.js';
import { withCleanup } from '../with-cleanup.js';

export class BasicWindow extends Window {
  get prefersX11() { return true; }

  constructor(options) {
    super(options);
    this.nativeTextInput = false;
    this.state = {menu: false, overlay: '', notice: '', ticks: 0, topmost: false, startup: false};
    this.selfTest = Boolean(this.options['self-test']);
    this.startupSupported = options.adapter.startupSupported !== false;
    this.width = 360;
    this.height = 360;
    this.editor = {placeholder: '', maxLength: 253};
    this.quit = () => {};
    this.requestDraw = () => {};
    this.rescheduleTick = () => {};
    this.setTopmost = () => {};
    this.setStartup = () => {};
    this.observeGeometry = () => {};
    this.openTextEditor = () => {};
    this.closeTextEditor = () => {};
    this.KEY = Key;
    this.bindHandlers('draw', 'click', 'key', 'tick', 'acceptText', 'cancelText', 'textInput');
    for (const name of ['click', 'key', 'acceptText', 'cancelText', 'textInput']) {
      if (!this[name]) continue;
      const handler = this[name];
      this[name] = (...args) => {
        const result = handler(...args);
        this.requestDraw();
        this.rescheduleTick();
        return result;
      };
    }
    if (this.key) {
      const handleKey = this.key;
      this.key = code => handleKey(normalizeKey(code));
    }
  }

  // Milliseconds until the next scheduled task; Infinity means input only.
  // Apps with deadlines compute the remaining wait, not a repeating interval.
  tickDelay() { return 33; }

  isTextEditing() { return false; }

  standardMenuItems(actions = [], options = {}) { return standardMenuItems(this, actions, options); }
  standardMenuAction(item) { return standardMenuAction(this, item); }

  drawAboutFooter(x, y) {
    if (this.privacyPolicyURL) {
      this.drawing.text('Privacy Policy', x, y, 10.0, this.theme.accent, false);
      this.privacyLinkBounds = {left:x - 55, right:x + 55, top:y - 15, bottom:y + 8};
    }
    this.drawing.text('Click to dismiss', x, y + 24.0, 10.0, this.theme.muted, false);
  }

  clickPrivacyLink(x, y) {
    const bounds = this.privacyLinkBounds;
    if (this.state.overlay !== 'about' || !bounds || !this.privacyPolicyURL ||
        x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) return false;
    this.openPrivacyPolicy();
    return true;
  }

  drawMenuCheckbox(x, y, checked, color) {
    drawMenuCheckbox(this.drawing, x, y, checked, color ?? this.theme.text);
  }

  drawMenuRows(items, x, y, rowHeight, size = 10.0) {
    items.forEach((item, index) => {
      const top = y + index * rowHeight;
      const color = item.enabled === false ? this.theme.muted : item.attention ? this.theme.accent : this.theme.text;
      if (item.checked !== undefined) this.drawMenuCheckbox(x, top, item.checked, color);
      this.drawing.text(item.label, x + (item.checked === undefined ? 0.0 : 18.0), top + 10.0,
        size, color, false, false);
    });
  }

  acceptText() {}
  cancelText() {}
  textInput() {}

  run() {
    const drawing = this.drawing = this.adapter.createDrawing(this);
    return withCleanup(() => {
      const finish = result => {
        if (this.callbackFailure) throw this.callbackFailure;
        return result;
      };
      if (this.options.render !== undefined) {
        drawing.render(this.options.render, 500, 500);
      } else {
        const running = this.adapter.runBasic(this);
        if (typeof running?.then === 'function') return Promise.resolve(running).then(finish);
      }
      finish();
    }, () => drawing.close());
  }
}
