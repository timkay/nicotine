import { ThemeStore } from '../theme/store.js';
import { roles, palettes, themeColors, validateTheme } from '../theme/model.js';
import { SettingsStore } from './store.js';
import { BackgroundApps } from '../lifecycle/registry.js';
import { File } from '../file.js';

// Shared Settings behavior. Presenters own controls, messages and window lifecycle.
export class SettingsController {
  constructor(owner = null) {
    if (owner && (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(owner.id) || typeof owner.title !== 'string' ||
        !owner.title.trim() || owner.title.length > 120)) throw Error('Invalid Settings owner.');
    this.owner = owner ? {id:owner.id, title:owner.title.trim()} : null;
    this.themes = new ThemeStore();
    this.appThemes = this.owner ? new ThemeStore(this.owner.id) : null;
    this.settings = new SettingsStore();
    this.background = ['android', 'ios'].includes(nicotine.platform) ? null : new BackgroundApps();
  }
  get themePath() {
    const home = this.settings.storage.environment(nicotine.platform === 'windows' ? 'USERPROFILE' : 'HOME');
    return home + '/Downloads/nicotine-theme.json';
  }
  applyTheme(theme, scope = 'all') {
    theme = validateTheme(theme);
    if (scope === 'all') return this.themes.save(theme);
    if (scope !== 'app' || !this.appThemes) throw Error('Unknown theme scope.');
    this.appThemes.saveApp(theme);
    return this.appThemes.value;
  }
  theme(scope = 'all') {
    if (scope === 'app' && this.appThemes) { this.appThemes.poll(); return this.appThemes.value; }
    this.themes.poll(); return this.themes.globalValue;
  }
  saveSettings(changes) {
    if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw Error('Invalid Settings changes.');
    return this.settings.save(changes);
  }
  editTheme(id, value, scope = 'all') {
    const theme = JSON.parse(JSON.stringify(this.theme(scope)));
    if (id === 'appearance') {
      const saved = this.themes.themes.find(item => 'saved:' + item.name === value);
      if (saved) return this.applyTheme(saved, scope);
      if (!['system', 'light', 'dark', 'custom'].includes(value)) throw Error('Unknown appearance.');
      if (value === 'custom' && theme.mode !== 'custom') theme.colors = {...themeColors(theme)};
      theme.mode = value;
    } else if (id === 'name') theme.name = String(value).trim();
    else if (id.startsWith('color:') && roles.includes(id.slice(6))) theme.colors[id.slice(6)] = String(value).trim();
    else if (id === 'restore') theme.colors = {...(theme.defaults || palettes.dark)};
    else throw Error('Unknown Settings action.');
    return this.applyTheme(theme, scope);
  }
  validateThemePath(path) {
    const absolute = typeof path === 'string' && (nicotine.platform === 'windows'
      ? /^(?:[a-z]:[\\/]|\\\\)/i.test(path) : /^\//.test(path));
    if (!absolute || path.length > 4096 || path.includes('\0') || !path.toLowerCase().endsWith('.json'))
      throw Error('Choose an absolute .json theme file path.');
  }
  importTheme(path, scope = 'all') {
    this.validateThemePath(path);
    return this.applyTheme(JSON.parse(File.open(path).text()), scope);
  }
  exportTheme(path, theme = this.themes.globalValue) {
    this.validateThemePath(path);
    this.settings.storage.writeText(path, JSON.stringify(validateTheme(theme), null, 2) + '\n');
  }
  backgroundRecords() { return this.background?.list() || []; }
  backgroundSnapshot() {
    return this.backgroundRecords().map(record => ({key:record.pid + ':' + record.startTime,
      title:record.title || record.name || 'Nicotine', version:record.version || ''}));
  }
  confirmation() {
    const records = this.backgroundRecords();
    return {keys:records.map(record => record.pid + ':' + record.startTime),
      text:'Quit these background apps?\n\n' + records.map(record => record.title || record.name || 'Nicotine').join('\n')};
  }
  process(action, keys) {
    if (!['show', 'quit'].includes(action) || !Array.isArray(keys) || keys.length > 512 ||
        keys.some(key => typeof key !== 'string' || key.length > 200))
      throw Error('Invalid background app selection.');
    const selected = new Set(keys);
    // Re-read authenticated live instances before acting: a PID alone is never authority.
    for (const record of this.backgroundRecords()) {
      if (!selected.has(record.pid + ':' + record.startTime)) continue;
      if (this.background[action](record) === false)
        throw Error('Cannot ' + action + ' ' + (record.title || record.name || 'the background app') + '.');
    }
  }
}
