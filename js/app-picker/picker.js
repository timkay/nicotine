import {pickerPreferences} from './preferences.js';
import {pickerDocument} from './document.js';
import { WebViewWindow } from '../nicotine/webview-window.js';
import { Adapter } from './adapter/adapter.js';

// Shared presentation and desktop spawning; each app owns its app source.
export class AppPicker extends WebViewWindow {
  constructor(id, title, url = 'https://nicotine.invalid/') {
    super({adapter: new Adapter(), id, identifier: 'com.thingcontrol.' + id,
      title, url, page: () => {}, documentHTML: '', decorated: true,
      chrome: ['linux', 'macos', 'windows'].includes(nicotine.platform) ? 'custom' : null});
    this.state.width = 800;
    this.state.height = 580;
  }
  preparePicker(extraScript = '') {
    this.prepare();
    this.preferencesPath = this.directory + '/launcher.json';
    try { this.preferences = pickerPreferences(JSON.parse(this.readText(this.preferencesPath))); }
    catch (_) { this.preferences = {}; }
    this.view = this.preferences.view === 'list' ? 'list' : 'grid';
    this.documentHTML = pickerDocument(this.title, this.styledWindow, extraScript);
  }
  persist() { this.writeText(this.preferencesPath, JSON.stringify(this.preferences, null, 2)); }
  send(value) { this.evaluate(`window.launcherReceive(${JSON.stringify(value)});`); }
  settings() { return {view:this.view, top:this.state.top, startup:this.login.enabled()}; }
  handlePicker(message) {
    if (message.action === 'view' && ['list','grid'].includes(message.view)) {
      this.preferences.view = this.view = message.view; this.persist();
    } else if (message.action === 'top') {
      this.state.top = !this.state.top; this.setTopmost(this.state.top); this.save();
    } else if (message.action === 'startup') this.login.set(!this.login.enabled());
    else if (message.action === 'quit') this.quit();
    else return false;
    this.send({settings:this.settings()});
    return true;
  }
}
