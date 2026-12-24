import { IssueReport } from './issue-report.js';
import { settingsTitle } from './title.js';
import { SettingsController } from './controller.js';
import { roles } from '../theme/model.js';
import { SettingsAppSession } from './app-session.js';
import { loggingCategories } from './logging-categories.js';

function canUpdate(state) {
  return !!state?.version && !state.busy && state.enabled !== false;
}

// Native presenters only draw these rows and deliver their IDs and values.
// Persistence and authenticated process selection stay independent of widgets.
export class NativeSettingsModel {
  constructor(section = 'overview', owner = null, session = null) {
    this.owner = owner;
    this.appSession = session || (owner?.session ? new SettingsAppSession(owner.session) : null);
    this.section = section;
    this.query = '';
    this.controller = new SettingsController(owner);
    this.scope = 'all';
    this.themes = this.controller.themes;
    this.settings = this.controller.settings;
    this.logCategories = owner ? loggingCategories(this.appSession?.snapshot()) : [];
    this.error = '';
    this.notice = '';
    this.path = this.controller.themePath;
  }
  get title() { return settingsTitle(this.owner); }
  get sections() {
    return [{id:'overview',title:'Overview'},
      ...(this.appSession?.snapshot()?.appSettings?.length ? [{id:'app',title:this.owner.title}] : []),
      {id:'themes',title:'Themes'},{id:'updates',title:'Updates'},
      {id:'closing',title:'Closing apps'},{id:'debugging',title:'Debugging'},{id:'report',title:'Report an issue'}];
  }
  get effectiveScope() {
    if (this.section === 'app') return 'app';
    return this.owner && ['themes','debugging','updates'].includes(this.section) ? this.scope : 'all';
  }
  get themeScope() { return this.effectiveScope; }
  get debugScope() { return this.effectiveScope; }
  snapshot() {
    this.themes.poll();
    const theme = this.controller.theme(this.themeScope), settings = this.settings.value;
    const rows = [];
    const add = (section, row) => rows.push({section, ...row});
    for (const row of this.appSession?.snapshot()?.appSettings || []) add('app', {...row,id:'app-setting:' + row.id});
    add('overview', {id:'overview-title',type:'label',label:'Overview'});
    add('overview', {id:'overview-scope',type:'label',label:'The Settings dialog is shared across all Nicotine apps and provides control over various capabilities. Some settings tabs can apply to either this app or all apps. See the choice in the top bar.'});
    if (this.section === 'report' || this.report) {
      this.report ||= new IssueReport(this.owner,this.appSession?.snapshot(),this.appSession?.app);
      this.report.poll();
      const r = this.report.view();
      add('report',{id:'report:description',type:'text',label:'What happened?',value:this.report.description});
      add('report',{id:'report:diagnostics',type:'label',label:r.diagnostics});
      add('report',{id:'report:as-user',type:'check',label:r.login ? 'Report as @' + r.login : 'Report as my GitHub account',enabled:!!r.login && !r.busy,value:r.asUser});
      add('report',{id:'report:sign-in',type:'button',label:'Sign in to GitHub…',enabled:!r.login && !r.signing && !r.busy});
      add('report',{id:'report:submit',type:'button',label:'Submit issue',enabled:!r.busy && !r.alreadySubmitted});
      add('report',{id:'report:diagnose',type:'button',label:'Diagnose with AI',enabled:!r.busy});
      add('report',{id:'report:ai-info',type:'label',label:'Diagnose with AI sends the description and system information above to Cloudflare Workers AI.'});
      add('report',{id:'report:status',type:'label',label:r.status});
      if (r.issue) add('report',{id:'report:open',type:'button',label:'Open issue on GitHub'});
    }
    const debugApp = this.debugScope === 'app' ? this.owner?.id : null;
    const debugSettings = this.settings.read();
    const debugging = this.settings.debugging(debugApp, debugSettings);
    if (debugApp) add('debugging', {id:'debug-follow',type:'check',label:'Follow all-apps setting',value:debugging.followGlobal});
    if (!debugApp || !this.logCategories.length) add('debugging', {id:'debug-enabled',type:'check',label:'Logging',value:debugging.enabled,
      enabled:!debugApp || !debugging.followGlobal});
    if (debugApp && this.logCategories.length) {
      const categories = this.settings.debuggingCategories(debugApp,this.logCategories,debugSettings);
      const selected = categories.filter(item => item.enabled).length;
      add('debugging', {id:'debug-category:all',type:'check',label:'All',
        value:selected === categories.length,mixed:selected > 0 && selected < categories.length});
      add('debugging', {id:'debug-category-divider',type:'separator',label:''});
      for (const item of categories) add('debugging', {id:'debug-category:' + item.id,
        type:'check',label:item.label,value:item.enabled});
    }
    add('debugging', {id:'debug-help',type:'label',label:'Basic error logs stay enabled. Detailed logging applies within a second of the next diagnostic event. Individual apps can override the all-apps default.'});
    add('debugging', {id:'debug-path',type:'label',label:'Logs: ' + this.settings.storage.userDirectory() + (debugApp ? '/' + debugApp + '/application.log' : '/<app>/application.log')});
    const options = ['System', 'Light', 'Dark', 'Custom'].map((label, index) => ({label, value:['system','light','dark','custom'][index]}));
    for (const saved of this.themes.themes) options.push({label:saved.name, value:'saved:' + saved.name});
    add('themes', {id:'appearance', type:'choice', label:'Appearance', value:theme.mode === 'custom' && this.themes.themes.some(item => item.name === theme.name) ? 'saved:' + theme.name : theme.mode, options});
    add('themes', {id:'theme-help', type:'label', label:this.themeScope === 'app'
      ? 'Changes apply immediately to ' + this.owner.title + '.'
      : 'This is the Default setting for apps. Changes apply immediately.'});
    if (theme.mode === 'custom') {
      add('themes', {id:'name', type:'text', label:'Name', value:theme.name});
      for (const role of roles) add('themes', {id:'color:' + role, type:'text', label:role[0].toUpperCase() + role.slice(1) + ' color', value:theme.colors[role]});
      add('themes', {id:'restore', type:'button', label:'Restore defaults'});
    }
    add('themes', {id:'path', type:'text', label:'Theme file (.json)', value:this.path});
    add('themes', {id:'import', type:'button', label:'Import theme'});
    add('themes', {id:'export', type:'button', label:'Export theme'});
    if (this.appSession) {
      const state = this.appSession.snapshot()?.updates;
      add('updates', {id:'app-heading',type:'label',label:'Updates for ' + (state?.distribution || this.owner.title)});
      if (state) {
        add('updates', {id:'app-version',type:'label',label:'Installed version: ' + (state.installed || '—')});
        add('updates', {id:'update-details',type:'button',label:this.updateDetails ? 'Hide details' : 'Details'});
        if (this.updateDetails) {
          add('updates', {id:'app-runtime',type:'label',label:'Nicotine v' + (state.runtime || '—')});
          if (state.nextRuntime) add('updates', {id:'app-next-runtime',type:'label',label:'Available runtime: v' + state.nextRuntime});
          if (state.source) add('updates', {id:'app:open-source',type:'button',label:'Source: ' + state.source});
        }
        add('updates', {id:'app-last-check',type:'label',label:'Last checked: ' + (state.lastChecked ? new Date(state.lastChecked).toLocaleString() : 'Never')});
        add('updates', {id:'app-status',type:'label',label:state.error || (state.restarting ? 'Restarting the app to apply the update…' : state.busy ? 'Checking…' : state.version ? 'Available: v' + state.version : state.lastChecked ? 'This app is up to date.' : '')});
        if (this.effectiveScope === 'app') add('updates', {id:'app-automatic',type:'choice',label:'Automatically check for updates',
          value:state.followGlobal !== false ? 'global' : state.automatic ? 'on' : 'off',enabled:state.enabled,
          options:[{value:'global',label:'Use global setting'},{value:'on',label:'On'},{value:'off',label:'Off'}]});
        if (state.version) add('updates', {id:'app:update-now',type:'button',label:'Update',enabled:canUpdate(state)});
        add('updates', {id:'app:check-updates',type:'button',label:'Check now',enabled:state.enabled && !state.busy});
      } else add('updates', {id:'app-closed',type:'label',label:'The app that opened Settings is no longer running.'});
    }
    if (this.effectiveScope === 'all') {
      add('updates', {id:'automatic', type:'check', label:'Automatically check for updates', value:settings.automatic});
      add('updates', {id:'updateFrequency', type:'choice', label:'Check frequency', value:settings.updateFrequency, enabled:settings.automatic, options:[{value:'15m',label:'Every 15 minutes'},{value:'daily',label:'Daily'},{value:'weekly',label:'Weekly'}]});
    }
    add('closing', {id:'closeBehavior', type:'choice', label:'Closing apps', value:settings.closeBehavior, options:[{value:'default',label:'Use app default'},{value:'quit',label:'Quit'}]});
    add('closing', {id:'closing-help', type:'label', label:'Use app default keeps AIM, Mesh and Relay running in the background. Other apps exit. Quit makes Close or Quit exit every app.'});
    const background = this.controller.backgroundRecords();
    add('closing', {id:'background-heading', type:'label', label:'Apps running in background'});
    if (!background.length) add('closing', {id:'background-empty', type:'label', label:'No apps are running in the background.'});
    for (const record of background) {
      const key = record.pid + ':' + record.startTime;
      const label = (record.title || record.name || 'Nicotine') + (record.version ? ' v' + record.version : '');
      add('closing', {id:'background:' + key,type:'label',label});
      add('closing', {id:'show:' + key,type:'button',label:'Show ' + label});
      add('closing', {id:'quit:' + key,type:'button',label:'Quit ' + label});
    }
    if (background.length) add('closing', {id:'quit-all',type:'button',label:'Quit all background apps'});
    const query = this.query.trim().toLowerCase();
    return {title:this.title, sections:this.sections, section:this.section, query:this.query, error:this.error, notice:this.notice,
      scope:{value:['overview','report'].includes(this.section) ? null : this.effectiveScope,owner:this.owner,
        appEnabled:!!this.owner && ['app','themes','debugging','updates'].includes(this.section),allEnabled:!['overview','app','report'].includes(this.section),
        enabled:!['overview','report'].includes(this.section)},
      rows:rows.filter(row => query ? row.label.toLowerCase().includes(query) : row.section === this.section)};
  }
  act(id, value) {
    this.error = ''; this.notice = '';
    try {
      if (id.startsWith('report:')) { this.report?.act(id.slice(7),value); return; }
      if (id === 'section') { this.section = value; this.query = ''; return; }
      if (id === 'search') { this.query = String(value); return; }
      if (['scope','debug-scope','theme-scope'].includes(id)) {
        if (value !== 'all' && !(value === 'app' && this.owner)) throw Error('Unknown debugging scope.');
        if (value === 'app' && !['themes','debugging','updates'].includes(this.section)) return;
        this.scope = value; return;
      }
      if (id === 'debug-enabled' || id === 'debug-follow') {
        const app = this.debugScope === 'app' ? this.owner?.id : null;
        this.settings.saveDebugging(app, id === 'debug-follow' ? (value ? null : this.settings.debugging(app).enabled) : value);
        return;
      }
      if (id.startsWith('debug-category:') && this.owner && this.debugScope === 'app') {
        this.settings.saveDebuggingCategories(this.owner.id,this.logCategories,id.slice(15),value);
        return;
      }
      if (id.startsWith('app-setting:')) { this.appSession?.changeSetting(id.slice(12),value); return; }
      if (id === 'update-details') { this.updateDetails = !this.updateDetails; return; }
      if (id === 'app-automatic' && ['global','on','off'].includes(value)) { this.appSession?.send('automatic-' + value); return; }
      if (id === 'app:update-now' && !canUpdate(this.appSession?.snapshot()?.updates)) return;
      if (id.startsWith('app:') && this.appSession) { this.appSession.send(id.slice(4)); return; }
      if (['automatic','prompt','updateFrequency','closeBehavior'].includes(id)) { this.controller.saveSettings({[id]:value}); return; }
      if (id === 'path') { this.path = String(value); return; }
      if (id.startsWith('show:') || id.startsWith('quit:')) {
        const action = id.startsWith('show:') ? 'show' : 'quit';
        this.process(action, [id.slice(action.length + 1)]); return;
      }
      if (id === 'quit-confirmed') { this.process('quit', value); return; }
      if (id === 'import' || id === 'export') {
        if (id === 'import') this.controller.importTheme(this.path, this.themeScope);
        else this.controller.exportTheme(this.path, this.controller.theme(this.themeScope));
        this.notice = id === 'import' ? 'Theme imported.' : 'Theme exported.';
      } else this.controller.editTheme(id, value, this.themeScope);
    } catch (error) { this.error = error.message || String(error); }
  }
  confirmation() {
    return {...this.controller.confirmation(),title:'Quit background apps',button:'Quit',action:'quit-confirmed'};
  }
  process(action, keys) { this.controller.process(action, keys); }
}
