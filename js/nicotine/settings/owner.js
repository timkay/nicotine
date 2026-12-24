import { appSettings, changeAppSetting } from './app-options.js';
import { loggingCategories } from './logging-categories.js';
import { runtimeVersion } from '../runtime-version.js';

const actions = ['automatic-global', 'automatic-on', 'automatic-off', 'follow-global', 'auto-update', 'prompt-update', 'check-updates',
  'update-now', 'update-anyway', 'open-source'];

// An owned Settings window calls its application directly. It needs no process
// registry, command file, service, or independent application lifetime.
export class SettingsOwner {
  constructor(app) { this.app = app; }
  snapshot() {
    const app = this.app;
    return {title:app.title, appSettings:appSettings(app), logging:{categories:loggingCategories(app.metadata)},
      updates:app.updates ? {...app.updates.state,enabled:true} :
        {installed:app.version,runtime:runtimeVersion,enabled:false,busy:false,
          error:'Updates are unavailable for this development build.'}};
  }
  send(action) {
    if (!actions.includes(action)) throw Error('Unknown app update action.');
    if (!this.app.updates) throw Error('Updates are unavailable for this build.');
    this.app.updateAction(action);
  }
  changeSetting(id, value) { return changeAppSetting(this.app, id, value); }
  presenterShouldClose() { return false; }
}
