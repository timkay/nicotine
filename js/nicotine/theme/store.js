import { Storage } from '../storage.js';
import { utf8 } from '../text.js';
import { File } from '../file.js';
import { defaultTheme, validateTheme, themeColors, validateLibrary } from './model.js';

export class ThemeStore {
  constructor(appId = null, localThemes = [], defaultChoice = 'default') {
    if (appId !== null && !/^[a-z0-9][a-z0-9-]*$/.test(appId)) throw Error('Invalid theme app identity.');
    this.storage = new Storage();
    const root = nicotine.platform === 'windows' ? this.storage.environment('LOCALAPPDATA')
      : nicotine.platform === 'macos' ? this.storage.environment('HOME') + '/Library/Application Support'
      : this.storage.environment('XDG_CONFIG_HOME') || this.storage.environment('HOME') + '/.config';
    this.directory = root + '/nicotine/theme';
    this.path = this.directory + '/selection.json';
    this.libraryPath = this.directory + '/library.json';
    this.appPath = appId ? this.directory + '/apps/' + appId + '.json' : null;
    this.defaultChoice = defaultChoice;
    this.localThemes = validateLibrary({version: 1, themes: localThemes}).themes;
    this.value = validateTheme(defaultTheme);
    this.poll();
  }
  read(path, maximum = 16384) {
    if (!path) return '';
    try { return utf8(File.open(path).bytes(maximum)); } catch (_) { return ''; }
  }
  poll() {
    const global = this.read(this.path), library = this.read(this.libraryPath, 131072), app = this.read(this.appPath);
    const source = JSON.stringify([global, library, app]);
    if (source === this.source) return false;
    this.source = source;
    try { this.globalValue = global ? validateTheme(JSON.parse(global)) : validateTheme(defaultTheme); }
    catch (_) { this.globalValue = validateTheme(defaultTheme); }
    let custom = [];
    try { if (library) custom = validateLibrary(JSON.parse(library)).themes; } catch (_) { /* Invalid library does not hide app-local themes. */ }
    const themes = new Map();
    for (const theme of custom) themes.set(theme.name, theme);
    this.themes = [...themes.values()].sort((a, b) => a.name.localeCompare(b.name));
    this.choice = this.defaultChoice;
    this.appTheme = null;
    try {
      const override = app ? JSON.parse(app) : null;
      if (override?.version === 1 && override.theme) this.appTheme = validateTheme(override.theme);
      if (override?.version === 1 && this.validChoice(override.choice)) this.choice = override.choice;
    } catch (_) { /* Invalid app preference uses its default. */ }
    // A named global palette follows subsequent edits to its saved entry.
    if (this.globalValue.mode === 'custom') this.globalValue = themes.get(this.globalValue.name) || this.globalValue;
    this.value = this.choice === 'default' ? this.globalValue
      : this.choice === 'custom' && this.appTheme ? this.appTheme
      : this.choice.startsWith('local:') ? this.localThemes.find(theme => theme.name === this.choice.slice(6)) || this.globalValue
      : this.choice.startsWith('saved:') ? themes.get(this.choice.slice(6)) || this.globalValue
      : validateTheme({...defaultTheme, mode: this.choice});
    return true;
  }
  validChoice(choice) {
    return typeof choice === 'string' && (['default', 'system', 'light', 'dark'].includes(choice) ||
      choice === 'custom' && !!this.appTheme ||
      this.themes.some(theme => choice === 'saved:' + theme.name) || this.localThemes.some(theme => choice === 'local:' + theme.name));
  }
  select(choice) {
    this.poll();
    if (!this.appPath || !this.validChoice(choice)) throw Error('Unknown app theme.');
    this.storage.writeText(this.appPath, JSON.stringify({version: 1, choice, theme:this.appTheme}) + '\n');
    this.poll();
  }
  saveApp(value) {
    if (!this.appPath) throw Error('Missing theme app identity.');
    this.poll();
    const theme = validateTheme(value);
    if (theme.mode === 'custom') {
      const previous = this.appTheme?.name === theme.name ? this.appTheme : null;
      theme.defaults = {...(previous?.defaults || theme.defaults || theme.colors)};
    }
    // An app-only edit must not mutate a named palette shared by other apps.
    this.storage.writeText(this.appPath, JSON.stringify({version:1,choice:theme.mode,
      theme:theme.mode === 'custom' ? theme : this.appTheme}) + '\n');
    this.poll();
    return this.value;
  }
  save(value) {
    const theme = validateTheme(value);
    if (theme.mode === 'custom') {
      let saved = {version: 1, themes: []};
      const source = File.readText(this.libraryPath, 131072);
      if (source) saved = validateLibrary(JSON.parse(source));
      const previous = saved.themes.find(item => item.name === theme.name);
      theme.defaults = {...(previous?.defaults || previous?.colors || theme.defaults || theme.colors)};
      saved.themes = saved.themes.filter(item => item.name !== theme.name);
      saved.themes.push(theme);
      validateLibrary(saved);
      this.storage.writeText(this.libraryPath, JSON.stringify(saved, null, 2) + '\n');
    }
    this.storage.writeText(this.path, JSON.stringify(theme, null, 2) + '\n');
    this.poll();
    return theme;
  }
  get settings() {
    return {choice: this.choice, choices: [{value: 'default', label: 'Default (follow Settings)'},
      ...['system', 'light', 'dark'].map(value => ({value, label: value[0].toUpperCase() + value.slice(1)})),
      ...(this.appTheme ? [{value:'custom',label:this.appTheme.name + ' (this app)'}] : []),
      ...this.localThemes.map(theme => ({value: 'local:' + theme.name, label: theme.name})),
      ...this.themes.map(theme => ({value: 'saved:' + theme.name, label: theme.name + (this.localThemes.some(local => local.name === theme.name) ? ' (saved)' : '')}))]};
  }
  get colors() { return themeColors(this.value); }
}
