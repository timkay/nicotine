import { appSettings, changeAppSetting } from './app-options.js';
import { Storage } from '../storage.js';
import { File } from '../file.js';
import { WindowProcess } from '../window-process/adapter.js';
import { profileUUID } from '../window-state.js';
import { runtimeVersion } from '../runtime-version.js';
import { loggingCategories } from './logging-categories.js';

const actions = ['automatic-global', 'automatic-on', 'automatic-off', 'follow-global', 'auto-update', 'prompt-update', 'check-updates',
  'update-now', 'update-anyway', 'open-source'];
function read(path) {
  try { return JSON.parse(File.open(path).text()); } catch (_) { return null; }
}

// Settings sends named actions back to the running app. Its existing updater
// owns downloads, verification and the runtime/app restart handoff.
export class SettingsAppSession {
  static resume(app) {
    const storage = new Storage();
    const text = storage.environment('NICOTINE_SETTINGS_RESUME');
    if (!text) return null;
    storage.setEnvironment('NICOTINE_SETTINGS_RESUME', null);
    try {
      const value = JSON.parse(text);
      if (value.id !== app.id) return null;
      const session = new SettingsAppSession(value.token);
      const previous = read(session.statePath);
      if (!previous?.handoffUntil || previous.handoffUntil < Date.now()) return null;
      session.publish(app);
      session.reopen = value.reopen === true;
      return session;
    } catch (_) { return null; }
  }
  constructor(token = profileUUID()) {
    if (!/^[0-9a-f-]{36}$/.test(token)) throw Error('Invalid Settings app session.');
    this.token = token;
    this.storage = new Storage();
    this.process = new WindowProcess();
    this.directory = this.storage.userDirectory() + '/settings-sessions/' + token;
    this.statePath = this.directory + '/state.json';
    this.actionsPath = this.directory + '/actions.json';
    this.presenterPath = this.directory + '/presenter.json';
  }
  publish(app) {
    if (this.handoff) return;
    const state = {
      pid:this.process.pid, startTime:this.process.startTime(this.process.pid), title:app.title,
      windowParent:this.windowParent || null,
      appSettings:appSettings(app), appSettingsError:this.settingError || '',
      logging:{categories:loggingCategories(app.metadata)},
      updates:app.updates ? {...app.updates.state, enabled:true} :
        {installed:app.version, runtime:runtimeVersion, enabled:false, busy:false,
          error:'Updates are unavailable for this development build.'},
    };
    const text = JSON.stringify(state);
    if (text !== this.previous) {
      this.storage.writeText(this.statePath, text);
      this.previous = text;
    }
  }
  snapshot() {
    const state = read(this.statePath);
    if (state?.handoffUntil > Date.now()) return {...state,
      updates:{...state.updates,enabled:false,busy:true,restarting:true,error:''}};
    if (!state || !Number.isInteger(state.pid) || state.pid <= 1 ||
        this.process.startTime(state.pid) !== state.startTime) return null;
    return state;
  }
  beginUpdate(app, closeSettings = false) {
    this.publish(app);
    const state = read(this.statePath);
    this.handoff = true;
    this.storage.writeText(this.statePath, JSON.stringify({...state,closeSettings,handoffUntil:Date.now() + 120000}));
    return {id:app.id,token:this.token,...(closeSettings ? {reopen:true,presenter:read(this.presenterPath)} : {})};
  }
  registerPresenter() {
    this.storage.writeText(this.presenterPath, JSON.stringify({pid:this.process.pid,
      startTime:this.process.startTime(this.process.pid)}));
  }
  closePresenter() { this.process.remove(this.presenterPath); }
  presenterShouldClose() {
    if (nicotine.platform !== 'windows') return false;
    const state = this.snapshot();
    return !state || state.closeSettings === true;
  }
  cancelUpdate(app) {
    this.handoff = false;
    this.previous = null;
    this.publish(app);
  }
  close() {
    if (this.handoff) return;
    this.process.remove(this.statePath);
    this.process.remove(this.actionsPath);
  }
  changeSetting(id, value) { this.enqueue({setting:id,value}); }
  send(action) {
    if (!actions.includes(action)) throw Error('Unknown app update action.');
    const state = this.snapshot();
    if (!state) throw Error('The app that opened Settings is no longer running.');
    if (!state.updates.enabled) throw Error('Updates are unavailable for this build.');
    this.enqueue({action});
  }
  enqueue(request) {
    const state = this.snapshot();
    if (!state) throw Error('The app that opened Settings is no longer running.');
    this.storage.withLock(this.actionsPath + '.lock', () => {
      const queue = read(this.actionsPath) || [];
      if (!Array.isArray(queue) || queue.length >= 32) throw Error('Too many pending update actions.');
      queue.push({...request, pid:state.pid, startTime:state.startTime});
      this.storage.writeText(this.actionsPath, JSON.stringify(queue));
    });
  }
  poll(app) {
    if (this.handoff) return;
    if (this.reopen) {
      this.reopen = false;
      app.openSettings('updates');
    }
    if (Date.now() < (this.nextPoll || 0)) return;
    this.nextPoll = Date.now() + 500;
    let pending = [];
    if (read(this.actionsPath)?.length) this.storage.withLock(this.actionsPath + '.lock', () => {
      pending = read(this.actionsPath) || [];
      this.storage.writeText(this.actionsPath, '[]');
    });
    for (const request of Array.isArray(pending) ? pending : []) {
      if (request.pid !== this.process.pid || request.startTime !== this.process.startTime(this.process.pid)) continue;
      if (typeof request.setting === 'string') {
        try { changeAppSetting(app, request.setting, request.value); this.settingError = ''; }
        catch (error) { this.settingError = error.message; }
      }
      else if (actions.includes(request.action)) app.updateAction(request.action);
    }
    this.publish(app);
  }
}
