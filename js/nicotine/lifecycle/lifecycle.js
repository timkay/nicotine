import { SettingsStore } from '../settings/store.js';

// Window close follows the shared policy unless an app has a separate process
// Quit action. app.quit() always exits, including updates and reload handoffs.
export class AppLifecycle {
  constructor(app) { this.app = app; this.settings = new SettingsStore(); }
  closeRequested() {
    const app = this.app;
    if (!['linux', 'windows', 'macos'].includes(nicotine.platform) || app.noninteractive ||
        app.shuttingDown || app.windowLaunch?.stopping ||
        (!app.separateQuitAction && this.settings.value.closeBehavior === 'quit') ||
        !app.backgroundOnClose || (typeof app.minimize !== 'function' && typeof app.hide !== 'function')) return true;
    app.save?.();
    app.beforeBackground?.();
    if (app.minimize) app.minimize();
    else { app.hide(); this.hidden = true; }
    this.refresh();
    return false;
  }
  get background() {
    const minimized = this.app.isMinimized?.();
    return (!!this.hidden || minimized === true) && !this.app.hasVisibleChildren;
  }
  refresh() { this.app.windowInstance?.setBackground(this.background); }
  visible() { this.hidden = false; this.refresh(); }
  show() {
    this.visible();
    this.app.raise?.();
  }
}
