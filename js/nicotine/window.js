import { errorDescription } from './error-description.js';
import {pumpJobs} from './pump-jobs.js';
import { ThemeStore } from './theme/store.js';
import { themeColors } from './theme/model.js';
import { runHostWatchdog } from './diagnostics/host-adapter.js';
import { ErrorWindow } from './error-window.js';
import { WindowApplication } from './window-application/application.js';
import { watchApplication } from './reload/reload.js';
import { WindowGeometry } from './window-geometry.js';
import { visibleFrame } from './window-visibility.js';
import { WindowInstance } from './window-instance.js';
import { WindowLaunch } from './window-launch.js';
import { menuLabels } from './menu-model.js';
import { AppUpdates } from './updates/window/controller.js';
import { AppLifecycle } from './lifecycle/lifecycle.js';
import { openURL } from './open-url.js';
import { updateCatalog } from './updates/policy.js';
import { openLogWindow } from './log-viewer/companion.js';
import { withCleanup } from '../with-cleanup.js';

// Native event loops do not run the JavaScript job queue themselves. All
// windows share that queue; a job can reenter a native loop in another window.


// Standard Wayland toplevels delegate placement and stacking to the compositor.
// Native adapters report their actual backend, rather than guessing from the OS.
export function windowCapabilities(backend) {
  const wayland = backend.toLowerCase().includes('wayland');
  return {alwaysOnTop: !wayland, restorePosition: !wayland,
    limitation: wayland ? 'This Wayland desktop controls window stacking and placement. Use its window rules or XWayland.' : ''};
}

// Shared lifecycle and geometry. Native resources belong to the supplied adapter.
export class Window extends WindowApplication {
  constructor({adapter, id, title, preferences = adapter.preferences || {}, reload = true, cascade = 'single', cascadeGroup = id, updateOwner = null}) {
    super({adapter, id, title, preferences});
    this.updateOwner = updateOwner?.updateOwner || updateOwner || this;
    this.callbackFailure = null;
    this.childWindows = new Set();
    this.childWindowGeneration = 0;
    this.windowCapabilities = windowCapabilities('native');
    this.reloadEnabled = reload;
    if (![false, true, 'single'].includes(cascade)) throw Error('cascade must be false, true, or "single"');
    this.windowMode = cascade === 'single' ? 'single' : cascade ? 'cascade' : 'normal';
    this.cascade = cascade === true;
    this.cascadeGroup = cascadeGroup;
  }

  get argumentDefinitions() {
    return {...super.argumentDefinitions, 'window-mode': {value: 'MODE', help: 'Window behavior: normal, cascade, or single'}, theme: {value: 'NAME', help: 'Persist an app theme: Default, System, Light, Dark, or a saved name'}, 'window-watchdog': {value: 'FILE', foreground: true}, 'self-test': {foreground: true}, 'model-test': {foreground: true},
      'engine-test': {foreground: true}, 'ui-test': {foreground: true},
      render: {value: 'PNG', foreground: true}, probe: {foreground: true}};
  }

  // Keep the boundary outside run() so application overrides are covered too.
  prepareArguments(args = nicotine.args) {
    if (!super.prepareArguments(args)) return false;
    if (this.metadata?.update_catalog !== false && this.updateOwner === this && nicotine.packaged && !this.noninteractive && !nicotine.directory().development) {
      try { this.updates ??= new AppUpdates(this); }
      catch (error) { console.error('App updates unavailable: ' + error.message); }
    }
    return true;
  }

  start() {
    if (this.adapter.startWindow) return this.adapter.startWindow(this);
    const automated = this.noninteractive;
    let ran = false;
    const close = () => {
      let failure;
      for (const release of [() => this.updates?.close(), () => this.closeWindowGeometry(),
        () => this.windowInstance?.close(), () => this.windowLaunch?.close()]) {
        try { release(); } catch (error) { failure ??= error; }
      }
      if (failure) throw failure;
    };
    const finish = result => {
      if (!ran) return result;
      this.finishLaunch(this.callbackFailure ? 1 : 0);
      if (this.updates?.restart) { this.updates.launch(); return result; }
      // run() has released native resources and any single-instance session lock.
      if (this.reloadMonitor?.requested && !this.windowLaunch?.stopping) {
        this.updates?.prepareReload();
        this.reloadMonitor.launch();
      }
      return result;
    };
    const fail = error => {
      this.installApplicationLog();
      this.logDiagnostic?.('fatal', {message: errorDescription(error).slice(0, 4000)});
      this.failLaunch();
      if (!automated) new ErrorWindow(this.adapter, this.title, error).show();
      throw error; // Preserve the original diagnostic and unsuccessful exit status.
    };
    try {
      const result = withCleanup(() => {
        if (this.options['window-watchdog']) return runHostWatchdog(this.options['window-watchdog']);
        if (!this.prepareArguments()) { this.cancelLaunch?.(); return; }
        this.installApplicationLog();
        if (this.options['window-mode'] !== undefined) {
          const mode = this.options['window-mode'];
          if (!['normal', 'cascade', 'single'].includes(mode)) throw Error('Unknown window mode: ' + mode);
          this.windowMode = mode;
          this.cascade = mode === 'cascade';
        }
        if (!automated) {
          this.windowLaunch = new WindowLaunch(this);
          this.windowLaunch.prepare();
        }
        if (!automated && this.windowMode === 'single') {
          this.windowInstance = new WindowInstance(this);
          if (!this.windowInstance.owned) { this.cancelLaunch?.(); return; }
        }
        this.beginLaunch();
        this.windowLaunch?.ready();
        this.configureDisplay();
        if (this.options.theme !== undefined) {
          this.themeStore ??= new ThemeStore(this.id, this.themes, this.defaultTheme);
          const name = this.options.theme;
          this.themeStore.select(['default', 'system', 'light', 'dark'].includes(name.toLowerCase()) ? name.toLowerCase()
            : this.themes.some(theme => theme.name === name) ? 'local:' + name : 'saved:' + name);
        }
        if (this.reloadEnabled && !automated) {
          this.reloadMonitor = watchApplication(() => this.closeForReload());
        }
        ran = true;
        return this.run();
      }, close);
      if (typeof result?.then === 'function') return result.then(finish).catch(fail);
      return finish(result);
    }
    catch (error) { return fail(error); }
  }

  receiveThemeMessage(text) {
    if (text === 'nicotine-log:open') { this.openLog(); return true; }
    if (text === 'nicotine-settings:open') { this.openSettings(); return true; }
    if (text === 'nicotine-window:close') { this.requestClose(); return true; }
    if (text === 'nicotine-window:minimize') { this.minimize?.(); return true; }
    if (text === 'nicotine-window:maximize') { this.adapter.toggleMaximize(this); return true; }
    if (text === 'nicotine-window:quit') { this.updateOwner.quit(); return true; }
    if (text.startsWith('nicotine-toolbar:menu:')) {
      const rect = JSON.parse(text.slice('nicotine-toolbar:menu:'.length));
      if (!Array.isArray(rect) || rect.length !== 4 ||
          !rect.every(value => Number.isInteger(value) && Math.abs(value) < 16384) || rect[2] <= 0 || rect[3] <= 0)
        throw Error('Invalid toolbar menu position');
      this.showDockMenu?.(rect);
      return true;
    }
    if (text.startsWith('nicotine-update:')) {
      if (this.updateOwner !== this) return true;
      const action = text.slice('nicotine-update:'.length);
      if (action !== 'state') this.updateAction(action);
      this.updates?.publishMenu(action === 'state');
      return true;
    }
    if (!text.startsWith('nicotine-theme:')) return false;
    try {
      if (text.length > 4096) throw Error('Theme selection is too large.');
      const message = JSON.parse(text.slice(15));
      this.themeStore ??= new ThemeStore(this.id, this.themes, this.defaultTheme);
      if (message.action === 'open-editor') {
        try {
          this.openSettings('themes');
          this.evaluate('document.getElementById("nicotine-theme-dialog")?.close();');
        } catch (error) {
          this.evaluate('window.nicotineThemeError?.(' + JSON.stringify(error.message) + ');');
        }
        return true;
      }
      this.selectTheme(message.choice);
    } catch (error) {
      // The app keeps its previous theme if a selection is invalid.
      console.error(error.message);
    }
    return true;
  }

  selectTheme(choice) {
    this.themeStore.select(choice);
    this.nextThemePoll = 0;
    this.pollReload();
    this.updateAppearance?.();
    this.ui?.render?.();
    this.requestDraw?.();
  }

  openLog() {
    const owner = this.updateOwner;
    if (owner !== this) return owner.openLog?.();
    if (this.logWindow && !this.logWindow.closed) return this.logWindow.show();
    if (this.logOpening) return this.logOpening;
    const generation = this.childWindowGeneration;
    const opening = openLogWindow(this, generation)
      .catch(error => { this.adapter.showError?.(error); return null; })
      .finally(() => { if (this.logOpening === opening) this.logOpening = null; });
    this.logOpening = opening;
    return opening;
  }

  loadSettingsPresenter() { return import('./settings/owned-native.js'); }

  openSettings(section = null) {
    section ??= this.appSettings?.().length ? 'app' : 'overview';
    if (['android', 'ios'].includes(nicotine.platform)) {
      return import('./settings/mobile-entry.js').then(module => module.openMobileSettings(this, section)).catch(error => {
        if (this.adapter.disposed) return;
        if (this.updates) {
          this.updates.actionError = error.message;
          this.updates.publishMenu();
        }
        this.adapter.showError?.(error);
      });
    }
    if (this.settingsWindow && !this.settingsWindow.closed) return this.settingsWindow.show(section);
    this.settingsWindow?.close();
    if (this.settingsOpening) return this.settingsOpening.then(handle => handle?.show(section));
    const generation = this.childWindowGeneration;
    const opening = import('./settings/owned.js').then(module => generation === this.childWindowGeneration
      ? module.openOwnedSettings(this,section,generation) : null)
      .catch(error => {
        if (generation === this.childWindowGeneration) this.adapter.showError?.(error);
        return null;
      })
      .finally(() => { if (this.settingsOpening === opening) this.settingsOpening = null; });
    this.settingsOpening = opening;
    return opening;
  }

  editThemes() { return this.openSettings('themes'); }

  openThemeDialog() {
    this.state.menu = false;
    this.state.overlay = '';
    this.theme; // Initialize the shared store before reading its choices.
    this.themeStore.poll();
    this.requestDraw?.();
    const present = this.ui?.showThemeDialog?.bind(this.ui) || this.showThemeDialog;
    if (!present) throw Error('Theme chooser is unavailable for this window.');
    present(this.themeStore.settings, choice => this.selectTheme(choice), () => {
      try { this.editThemes(); }
      catch (error) { console.error(error.message); }
    });
  }

  get settingsMenuLabel() { return menuLabels.settings; }
  get themes() { return []; }
  get includeUpdateMenu() { return this.updateOwner === this && !!this.updates; }
  get updateMenuItems() { return this.includeUpdateMenu ? this.updates?.items || [] : []; }

  // Native canvas apps position their own menu glyphs. Keep the indicator
  // shared while letting each app place it in its existing coordinate system.
  drawUpdateDot(x, y, radius = 3.0, drawing = this.drawing) {
    if (!this.updateMenuItems.some(item => item.attention)) return;
    drawing.circle(x, y, radius);
    drawing.color('d88a00');
    drawing.fill();
  }

  openUpdateSource() {
    const url = updateCatalog(this.updateOwner.updates?.store.metadata || this.updateOwner.metadata);
    if (url) return openURL(url, this);
  }

  openPrivacyPolicy() {
    if (this.privacyPolicyURL) return openURL(this.privacyPolicyURL, this);
  }

  openUpdatesDialog() {
    if (!['android', 'ios'].includes(nicotine.platform)) return this.openSettings('updates');
    if (this.state) this.state.menu = false;
    this.requestDraw?.();
    if (this.evaluate) {
      this.updates.publishMenu(true);
      this.evaluate('window.nicotineOpenUpdates?.();');
      return;
    }
    const present = this.ui?.showUpdatesDialog?.bind(this.ui) || this.showUpdatesDialog;
    if (present) return present();
    return this.openSettings('updates');
  }

  updateAction(action) {
    const checkbox = this.updateMenuItems.some(item => item.id === action && item.checked !== undefined);
    if (!this.updates?.action(action)) return false;
    if (this.state && !checkbox) this.state.menu = false;
    this.refreshUpdateMenu?.();
    this.requestDraw?.();
    return true;
  }
  get defaultTheme() { return 'default'; }
  get backgroundOnClose() { return false; }
  get separateQuitAction() { return this.backgroundOnClose; }

  onCloseRequested() { return (this.lifecycle ??= new AppLifecycle(this)).closeRequested(); }
  requestClose() { if (this.onCloseRequested() !== false) this.quit(); }
  reveal() {
    this.ensureWindowVisible?.();
    (this.lifecycle ??= new AppLifecycle(this)).show();
  }

  get theme() {
    const store = this.themeStore ??= new ThemeStore(this.id, this.themes, this.defaultTheme);
    return themeColors(store.value,
      store.value.mode === 'system' ? this.adapter.darkAppearance?.() ?? true : false);
  }

  pollReload() {
    pumpJobs();
    this.pollLaunchSuccess();
    this.updates?.poll();
    for (const child of [...this.childWindows]) {
      child.poll?.();
      if (child.closed) this.childWindows.delete(child);
    }
    this.windowLaunch?.poll(() => this.quit());
    if (this.windowLaunch?.stopping) return;
    this.dockGuest?.poll();
    this.dockNative?.poll?.();
    this.lifecycle?.refresh();
    this.windowInstance?.poll(() => this.reveal(), () => { if (this.lifecycle?.background) this.quit(); },
      payload => this.receiveActivation?.(payload));
    if (this.reloadAllowed !== false) this.reloadMonitor?.poll();
    const now = Date.now();
    if (now < (this.nextThemePoll || 0)) return;
    this.nextThemePoll = now + 1000;
    if (!this.themeStore) this.themeStore = new ThemeStore(this.id, this.themes, this.defaultTheme);
    // Reapply after page navigation too; the page ignores unchanged selections.
    this.themeStore.poll();
    if (this.documentHTML !== null && this.documentHTML !== undefined && this.evaluate)
      this.evaluate('window.nicotineApplyTheme?.(' + JSON.stringify([this.themeStore.value, this.themeStore.settings]).slice(1, -1).replaceAll('<', '\\u003c') + ');');
    const colors = JSON.stringify(this.themeStore.colors);
    if (colors !== this.lastThemeColors) {
      this.lastThemeColors = colors;
      this.requestDraw?.();
    }
  }

  reloadDelay(delay) { return this.reloadMonitor || this.windowLaunch || this.windowInstance?.owned ? Math.min(delay, 1000) : delay; }

  closeForReload() {
    // A reload is a process handoff, not the user's Close-to-background action.
    this.shuttingDown = true;
    this.quit();
  }

  configureDisplay() {
    if (nicotine.platform !== 'linux' || this.options['model-test'] || this.options.render) return;
    const libc = Native.library('libc.so.6');
    const environment = name => libc.str.getenv(name) || '';
    // A basic window can inherit our old Wayland-first default via exec.
    const inheritedGtkDefault = this.prefersX11 && environment('GDK_BACKEND') === 'wayland,x11,*';
    // Launchers and automatic restarts can retain stale XWayland credentials.
    // Refresh from the current desktop session, preserving forwarded displays
    // and explicit native-Wayland backend choices.
    if (environment('WAYLAND_DISPLAY') &&
        ['', 'xcb'].includes(environment('QT_QPA_PLATFORM')) &&
        (inheritedGtkDefault || ['', 'x11', 'x11,wayland'].includes(environment('GDK_BACKEND')))) {
      const stream = libc.ptr.popen('systemctl --user show-environment 2>/dev/null', 'r');
      if (!Native.isNull(stream)) {
        const buffer = new ArrayBuffer(8192), session = {};
        try {
          for (;;) {
            const line = libc.str.fgets(buffer, buffer.byteLength, stream);
            if (!line) break;
            const match = line.match(/^(DISPLAY|XAUTHORITY)=([^\r\n]+)[\r\n]*$/);
            if (match) session[match[1]] = match[2];
          }
        } finally { libc.pclose(stream); }
        if (session.DISPLAY && (!environment('DISPLAY') || environment('DISPLAY') === session.DISPLAY)) {
          for (const [name, value] of Object.entries(session)) libc.setenv(name, value, 1);
        }
      }
    }
    if (environment('DISPLAY')) {
      libc.setenv('QT_QPA_PLATFORM', environment('WAYLAND_DISPLAY') ? 'wayland;xcb' : 'xcb', 0);
      // Docking requires X11. Basic windows prefer it for window stacking
      // and placement, with Wayland as a fallback. Honor explicit overrides.
      const gtkBackend = this.dockable || !environment('WAYLAND_DISPLAY') ? 'x11'
        : this.prefersX11 ? 'x11,wayland' : 'wayland,x11,*';
      libc.setenv('GDK_BACKEND', gtkBackend, Number(inheritedGtkDefault));
    }
  }

  setWindowBackend(backend) {
    this.windowCapabilities = windowCapabilities(backend);
    return this.windowCapabilities;
  }

  placeWindow(frame, available, yUp = false) {
    if (!this.windowCapabilities.restorePosition || this.selfTest || this.engineTest) return frame;
    this.windowGeometry ||= new WindowGeometry(this.id, undefined, this.cascadeGroup);
    return this.windowGeometry.place(frame, available, this.cascade, yUp);
  }

  recordWindowGeometry(frame) {
    if (this.selfTest || this.engineTest || !frame.every(Number.isFinite)) return;
    this.windowGeometry ||= new WindowGeometry(this.id, undefined, this.cascadeGroup);
    this.windowGeometry.observe(frame);
  }

  closeWindowGeometry() {
    this.childWindowGeneration++;
    this.settingsOpening = null;
    this.logOpening = null;
    this.logWindow = null;
    const resources = [...this.childWindows, this.windowGeometry];
    this.childWindows.clear();
    this.settingsWindow = null;
    this.windowGeometry = null;
    let failure;
    for (const resource of resources) {
      try { resource?.close(); } catch (error) { failure ??= error; }
    }
    if (failure) throw failure;
  }

  ownWindow(child) { if (child) this.childWindows.add(child); return child; }
  filterChildMessage(message) {
    return [...this.childWindows].some(child => child.filterMessage?.(message));
  }

  rgba(hex, alpha = 1.0) {
    const value = parseInt(hex.replace('#', ''), 16);
    return [((value >> 16) & 255) / 255.0, ((value >> 8) & 255) / 255.0,
      (value & 255) / 255.0, alpha];
  }

  fitGeometry(saved, available) {
    if (saved.length !== 4 || !saved.every(Number.isFinite)) return null;
    let [x, y, w, h] = saved;
    if (w < 180 || h < 180 || w > 8192 || h > 8192) return null;
    return visibleFrame([x, y, w, h], [available]);
  }

  rimSector(x, y, w, h) {
    const dx = x - w / 2, dy = y - h / 2;
    if (Math.hypot(dx, dy) < (Math.min(w, h) * 123.5) / 250 - 8) return -1;
    return (Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) + 8) % 8;
  }

  guarded(handler, fallback) {
    const app = this;
    return (...parameters) => {
      try {
        return handler(...parameters);
      } catch (error) {
        app.logDiagnostic?.('fatal', {message: errorDescription(error).slice(0, 4000)});
        app.callbackFailure = app.callbackFailure || error;
        app.failLaunch();
        app.quit();
        return fallback;
      }
    };
  }

}
