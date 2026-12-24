import { profileUUID, updateWindowState } from './window-state.js';

// A launch owns this object; child windows explicitly inherit it from parent.
// Browser storage is independent of the app's ordinary saved preferences.
export class BrowserProfile {
  constructor(option = false) {
    if (typeof option !== 'boolean' && (typeof option !== 'string' || !option.length || option.includes('\0')))
      throw Error('profile must be true, false, or a nonempty name');
    this.option = option;
    this.ephemeral = option === true;
    this.resources = new Map();
  }

  prepare(app) {
    if (this.directory) return;
    if (this.option === false) {
      this.id = app.adapter.profileIdentifier;
      this.directory = `${app.directory}/browser`;
      this.cache = `${app.directory}/cache`;
      return;
    }
    this.id = this.ephemeral ? profileUUID() : updateWindowState(app.id, 'profiles', state => {
      if (!Array.isArray(state.profiles)) state.profiles = [];
      let entry = state.profiles.find(entry => entry?.name === this.option &&
        /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(entry.id));
      if (!entry) { entry = {name: this.option, id: profileUUID()}; state.profiles.push(entry); }
      return entry.id;
    });
    // InPrivate WebView2 still needs an environment directory, but its cookies
    // and web storage use the unique in-memory profile name below.
    this.directory = `${app.directory}/browser-profiles/${this.ephemeral ? 'private' : this.id}`;
    this.cache = `${this.directory}/cache`;
  }

  acquire(backend, create, destroy) {
    let resource = this.resources.get(backend);
    if (!resource) {
      resource = {value: create(), users: 0, destroy};
      this.resources.set(backend, resource);
    }
    resource.users++;
    let released = false;
    return {value: resource.value, release: () => {
      if (released) return;
      released = true;
      if (--resource.users === 0) {
        this.resources.delete(backend);
        resource.destroy(resource.value);
      }
    }};
  }
}
