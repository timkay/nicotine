import { Storage } from '../storage.js';
import { File } from '../file.js';

// Repair just the section being edited. JSON arrays drop named properties on save.
function writableSection(parent, key) {
  const value = parent[key];
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  parent[key] = {};
  return parent[key];
}

// Global Nicotine settings are independent of app preferences and theme files.
// Mobile apps share this policy only when their OS sandbox shares this directory.
export class SettingsStore {
  constructor() {
    this.storage = new Storage();
    this.path = this.storage.userDirectory() + '/settings.json';
  }
  read() {
    try {
      const value = JSON.parse(File.open(this.path).text());
      if (value && typeof value === 'object' && !Array.isArray(value)) return value;
    } catch (_) {}
    return {};
  }
  get value() {
    const saved = this.read();
    return {automatic: saved.automatic !== false, prompt: saved.prompt === true,
      updateFrequency: ['15m', 'daily', 'weekly'].includes(saved.updateFrequency) ? saved.updateFrequency : '15m',
      closeBehavior: saved.closeBehavior === 'quit' ? 'quit' : 'default'};
  }
  get closeBehavior() { return this.value.closeBehavior; }
  debugging(app = null, saved = this.read()) {
    const value = saved.debugging || {};
    const override = app && value.apps?.[app];
    return {enabled: typeof override === 'boolean' ? override : value.enabled === true,
      followGlobal: typeof override !== 'boolean'};
  }
  saveDebugging(app, value) {
    if (app !== null && !/^[a-z0-9][a-z0-9-]{0,79}$/.test(app)) throw Error('Invalid app identity.');
    if (value !== null && typeof value !== 'boolean') throw Error('Invalid debugging setting.');
    this.update(saved => {
      const debugging = writableSection(saved, 'debugging');
      if (app === null) debugging.enabled = value === true;
      else {
        const apps = writableSection(debugging, 'apps');
        if (value === null) delete apps[app];
        else apps[app] = value;
      }
    });
  }
  debuggingCategories(app, categories, snapshot = this.read()) {
    const saved = snapshot.debugging?.categories?.[app] || {};
    const enabled = this.debugging(app, snapshot).enabled;
    return categories.map(item => ({...item, enabled:enabled && saved[item.id] !== false}));
  }
  saveDebuggingCategories(app, categories, id, enabled) {
    if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(app) || typeof enabled !== 'boolean' ||
        id !== 'all' && !categories.some(item => item.id === id)) throw Error('Invalid logging category.');
    this.update(saved => {
      const debugging = writableSection(saved, 'debugging');
      const selected = Object.fromEntries(this.debuggingCategories(app,categories,saved).map(item => [item.id,item.enabled]));
      for (const item of categories) if (id === 'all' || id === item.id) selected[item.id] = enabled;
      writableSection(debugging, 'categories')[app] = selected;
      writableSection(debugging, 'apps')[app] = Object.values(selected).some(Boolean);
    });
  }
  set closeBehavior(value) { this.save({closeBehavior:value}); }
  update(change) {
    this.storage.withLock(this.path + '.lock', () => {
      const saved = this.read();
      change(saved);
      this.storage.writeText(this.path, JSON.stringify(saved));
    });
  }
  save(changes) {
    this.update(saved => {
      for (const key of ['automatic', 'prompt']) {
        if (typeof changes[key] === 'boolean') saved[key] = changes[key];
      }
      if (['15m', 'daily', 'weekly'].includes(changes.updateFrequency))
        saved.updateFrequency = changes.updateFrequency;
      if (changes.closeBehavior === 'default' || changes.closeBehavior === 'quit')
        saved.closeBehavior = changes.closeBehavior;
    });
    return this.value;
  }
}
