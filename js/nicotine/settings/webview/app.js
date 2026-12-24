import { IssueReport } from '../issue-report.js';
import { settingsTitle } from '../title.js';
import { loggingCategories } from '../logging-categories.js';
import { SettingsController } from '../controller.js';
import { appHeaderBarDocument } from '../../app-header/header.js';
import { File } from '../../file.js';
import { base64 } from '../../../base64.js';
import { WebViewWindow } from '../../webview-window.js';
import { settingsAsset } from '../assets.js';
import { settingsSection } from './navigation.js';
import { settingsArguments } from '../launch.js';
import { Adapter } from '../adapter/adapter.js';
import { SettingsAppSession } from '../app-session.js';
import { withCleanup } from '../../../with-cleanup.js';

export class Settings extends WebViewWindow {
  constructor(section = null, companion = false, adapter = null, owner = null) {
    super({adapter: adapter || new Adapter(), id: 'theme', identifier: 'com.thingcontrol.theme', title: settingsTitle(owner),
      url: 'https://theme.nicotine.invalid/', page: () => {}, documentHTML: '', decorated: false,
      chrome:['android','ios'].includes(nicotine.platform) ? null : 'custom',
      reload: !companion, updateOwner: companion ? {} : null, cascade: false, dockable: false});
    this.settingsSection = section;
    this.windowTitle = this.title;
    this.settingsOwner = owner;
    this.windowParent = owner?.windowParent || null;
    this.appSession = owner?.session ? new SettingsAppSession(owner.session) : null;
    this.companion = companion;
    this.state.width = 720;
    this.state.height = 700;
    this.minimumWindowSize = [560, 520];
  }
  start() {
    if (!this.companion) return super.start();
    // A companion belongs to the caller's payload, whose version and identity
    // must never arbitrate against standalone Settings or another companion.
    // Each link opens its requested section without claiming the theme instance.
    return withCleanup(() => {
      if (!this.prepareArguments()) return;
      this.configureDisplay();
      return this.run();
    }, () => this.closeWindowGeometry());
  }
  startup() {
    const registration = super.startup();
    if (!this.companion) return registration;
    return {
      enabled: () => registration.enabled(),
      set: value => {
        // prepare() refreshes enabled registrations. A companion must not
        // replace standalone Settings' command merely by opening its window.
        if (value && registration.enabled()) return;
        if (value) this.launchArguments = settingsArguments(this.settingsSection);
        registration.set(value);
      }
    };
  }
  run() {
    const appIcon = this.settingsOwner
      ? `<img class="settings-owner-icon" alt="" src="data:image/png;base64,${base64(File.icon())}">`
      : '';
    this.documentHTML = appHeaderBarDocument(settingsAsset('webview/index.html').text(), 'Settings', {windowControls:true})
      .replaceAll('<!-- settings:owner-icon -->', appIcon)
      .replace('/* theme:model */', () => settingsAsset('../theme/model.js').text())
      .replace('/* theme:view */', () => settingsAsset('webview/view.js').text())
      .replace('/* settings:navigation */', () => settingsAsset('webview/navigation.js').text())
      .replace('/* settings:app-updates */', () => settingsAsset('../updates/webview/page.js').text())
      .replace('/* settings:view */', () => settingsAsset('webview/settings-view.js').text());
    this.controller = new SettingsController(this.settingsOwner);
    this.catalog = this.controller.themes;
    this.globalSettings = this.controller.settings;
    this.prepare();
    if (this.controller.background) this.sessionTick = () => this.refreshBackgroundApps();
    this.adapter.runWebView(this);
  }
  send(values) { this.evaluate('window.themeReceive(' + JSON.stringify(values).replaceAll('<', '\\u003c') + ');'); }
  refreshReport(force = false) {
    if (!this.report) return;
    this.report.poll();
    const report = this.report.view(), signature = JSON.stringify(report);
    if (force || signature !== this.reportPresentation) {
      this.reportPresentation = signature;
      if (force) report.description = this.report.description;
      this.send({report});
    }
  }
  pollReload() {
    this.refreshReport();
    super.pollReload();
    if (this.companion && this.appSession?.presenterShouldClose()) { this.quit(); return; }
    if (this.pageReady) { this.refreshAppUpdates(); this.refreshBackgroundApps(); }
  }
  refreshAppUpdates(force = false) {
    if (!this.appSession) return;
    if (!force && Date.now() < (this.nextAppPoll || 0)) return;
    this.nextAppPoll = Date.now() + 500;
    const state = this.appSession.snapshot();
    if (state?.windowParent && (state.windowParent !== this.windowParent ||
        this.parentDetached && !state.updates.busy && state.updates.error) && !state.updates.restarting) {
      this.setWindowParent?.(state.windowParent);
      this.windowParent = state.windowParent;
      this.parentDetached = false;
    }
    const options = JSON.stringify({title:this.settingsOwner.title,rows:state?.appSettings || [],error:state?.appSettingsError || ''});
    if (force || options !== this.appSettingsPresentation) {
      this.appSettingsPresentation = options;
      this.evaluate('window.settingsAppReceive?.(' + options.replaceAll('<', '\\u003c') + ');');
    }
    const value = {title:this.settingsOwner.title, ...(state?.updates ||
      {enabled:false, error:'The app that opened Settings is no longer running.'})};
    const presentation = JSON.stringify(value);
    if (force || presentation !== this.appPresentation) {
      this.appPresentation = presentation;
      this.evaluate('window.nicotineApplyUpdates?.(' + presentation.replaceAll('<', '\\u003c') + ');');
    }
  }
  receiveThemeMessage(text) {
    if (!text.startsWith('nicotine-update:')) return super.receiveThemeMessage(text);
    const action = text.slice('nicotine-update:'.length);
    try {
      if (action !== 'state') {
        if (!this.appSession) throw Error('Open Settings from an app to manage its updates.');
        if (action === 'update-now' || action === 'update-anyway') {
          this.setWindowParent?.(null);
          this.parentDetached = true;
        }
        this.appSession.send(action);
      }
      this.refreshAppUpdates(true);
    } catch (error) {
      if (this.parentDetached) {
        this.setWindowParent?.(this.windowParent);
        this.parentDetached = false;
      }
      this.send({error:error.message});
    }
    return true;
  }
  settings() { return {top: this.state.top, startup: this.login.enabled(), topSupported: this.windowCapabilities.alwaysOnTop}; }
  backgroundSnapshot() { return this.controller.backgroundSnapshot(); }
  refreshBackgroundApps(force = false) {
    // Native timers may fire before the page bridge exists. The ready message
    // requests its initial snapshot after the page can receive it.
    if (typeof this.evaluate !== 'function') return;
    if (!force && Date.now() < (this.nextBackgroundPoll || 0)) return;
    this.nextBackgroundPoll = Date.now() + 1000;
    try {
      const backgroundApps = this.backgroundSnapshot();
      const presentation = JSON.stringify(backgroundApps);
      if (force || presentation !== this.backgroundPresentation || this.backgroundError) {
        this.backgroundPresentation = presentation;
        this.backgroundError = this.controller.background ? '' : 'Background app management is available on desktop.';
        this.send({backgroundApps, backgroundError:this.backgroundError});
      }
    } catch (error) {
      if (error.message !== this.backgroundError) {
        this.backgroundError = error.message;
        this.send({backgroundError:this.backgroundError});
      }
    }
  }
  backgroundAction(action, keys) {
    this.controller.process(action, keys);
    this.refreshBackgroundApps(true);
  }
  handleMessage(text) {
    try {
      if (text.length > 20000) throw Error('Theme message is too large.');
      const message = JSON.parse(text);
      switch (message.action) {
        case 'report-view':
          this.report ||= new IssueReport(this.settingsOwner,this.appSession?.snapshot(),this);
          this.refreshReport(true);
          break;
        case 'report-action':
          if (!this.report) break;
          if (['submit','diagnose'].includes(message.name) && typeof message.description === 'string')
            this.report.act('description',message.description);
          this.report.act(message.name,message.value);
          this.refreshReport();
          break;
        case 'ready': {
          this.pageReady = true;
          this.refreshAppUpdates(true);
          this.send({theme: this.controller.theme('all'),
            themeScopes: {selected:'all', owner:this.settingsOwner,
              app:this.settingsOwner ? this.controller.theme('app') : null, all:this.controller.theme('all')},
            themes: this.catalog.themes, exportPath: this.controller.themePath, settings: this.settings(),
            debugging: this.debuggingSnapshot(),
            globalSettings: this.globalSettings.value, section: this.settingsSection || settingsSection(nicotine.args)});
          this.refreshBackgroundApps(true);
          break;
        }
        case 'apply': {
          const scope = message.scope === 'app' ? 'app' : 'all';
          const theme = this.controller.applyTheme(message.theme, scope);
          this.send({theme, themeScope:scope, themes:this.catalog.themes, applied:true,
            notice:scope === 'app' ? 'Applied to ' + this.settingsOwner.title + '.' : 'Applied to all Nicotine apps.'});
          break;
        }
        case 'save-debugging-category': {
          if (!this.settingsOwner) throw Error('No app selected.');
          this.globalSettings.saveDebuggingCategories(this.settingsOwner.id,loggingCategories(this.appSession?.snapshot()),message.category,message.value);
          this.send({debugging:this.debuggingSnapshot()});
          break;
        }
        case 'save-debugging': {
          if (message.scope !== 'all' && !(message.scope === 'app' && this.settingsOwner)) throw Error('Unknown debugging scope.');
          this.globalSettings.saveDebugging(message.scope === 'app' ? this.settingsOwner.id : null, message.value);
          this.send({debugging:this.debuggingSnapshot()});
          break;
        }
        case 'app-setting':
          this.appSession?.changeSetting(message.id, message.value);
          this.refreshAppUpdates(true);
          break;
        case 'save-settings':
          this.controller.saveSettings(message.settings);
          this.send({globalSettings:this.globalSettings.value, notice:'Settings saved.'});
          break;
        case 'show-background': this.backgroundAction('show', [message.key]); break;
        case 'quit-background': this.backgroundAction('quit', [message.key]); break;
        case 'quit-all-background': this.backgroundAction('quit', message.keys); break;
        case 'export': {
          const path = message.path;
          this.controller.exportTheme(path, message.theme);
          this.send({exported: true, notice: 'Exported to ' + path});
          break;
        }
        case 'top': this.state.top = !this.state.top; this.setTopmost(this.state.top); this.save(); this.send({settings: this.settings()}); break;
        case 'startup': this.login.set(!this.login.enabled()); this.send({settings: this.settings()}); break;
        case 'quit': this.quit(); break;
        default: throw Error('Unknown Settings action.');
      }
    } catch (error) { this.send({error: error.message}); }
  }
  debuggingSnapshot() {
    const snapshot = this.globalSettings.read();
    return {owner:this.settingsOwner, all:this.globalSettings.debugging(null, snapshot),
      app:this.settingsOwner ? this.globalSettings.debugging(this.settingsOwner.id, snapshot) : null,
      categories:this.settingsOwner ? this.globalSettings.debuggingCategories(this.settingsOwner.id,loggingCategories(this.appSession?.snapshot()), snapshot) : [],
      directory:this.globalSettings.storage.userDirectory()};
  }
}
export function runSettings(section = null, companion = true, adapter = null, owner = null) {
  return new Settings(section, companion, adapter, owner).start();
}
