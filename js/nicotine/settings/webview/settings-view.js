let settingsEnabled = false;
let reportDraftEdited = false;
let backgroundApps = [], backgroundPresentation = '', confirmedBackgroundKeys = [];
function selectSection(section, focus = false) {
  if (!settingsEnabled) return;
  const selected = ['overview', 'app', 'themes', 'updates', 'closing', 'debugging', 'report'].includes(section) ? section : 'overview';
  currentSection = selected;
  applySettingsScope();
  for (const name of ['overview', 'app', 'themes', 'updates', 'closing', 'debugging', 'report']) {
    byId('section-' + name).hidden = name !== selected;
    byId('nav-' + name).setAttribute('aria-current', name === selected ? 'page' : 'false');
  }
  if (selected === 'report') post('report-view');
  if (focus) byId('heading-' + selected).focus();
}
function receiveSettings(value) {
  if (value.report) {
    const r = value.report;
    if (!reportDraftEdited && typeof r.description === 'string')
      byId('report-description').value = r.description;
    byId('report-diagnostics').textContent = r.diagnostics;
    byId('report-account').textContent = r.login ? 'Report as @' + r.login : 'Report as my GitHub account';
    byId('report-as-user').checked = r.asUser;
    byId('report-as-user').disabled = !r.login || r.busy;
    byId('report-sign-in').disabled = !!r.login || r.signing || r.busy;
    byId('report-status').textContent = r.status;
    byId('report-link').hidden = !r.issue;
    byId('report-link').href = r.issue || '#';
    byId('report-submit').disabled = r.busy || r.alreadySubmitted;
    byId('report-diagnose').disabled = r.busy;
  }
  if (value.debugging) {
    debugSettings = value.debugging;
    scopeOwner = debugSettings.owner;
    applySettingsScope();
  }
  if (value.globalSettings) {
    settingsEnabled = true;
    byId('settings-sidebar').hidden = false;
    byId('automatic').checked = value.globalSettings.automatic;
    byId('update-frequency').value = value.globalSettings.updateFrequency;
    byId('update-frequency').disabled = !value.globalSettings.automatic;
    byId('close-behavior').value = value.globalSettings.closeBehavior === 'quit' ? 'quit' : 'default';
  }
  if (value.backgroundApps) showBackgroundApps(value.backgroundApps);
  if (value.backgroundError !== undefined) {
    byId('background-error').textContent = value.backgroundError;
    byId('background-error').hidden = !value.backgroundError;
    byId('background-apps').classList.toggle('muted', !!value.backgroundError);
  }
  if (value.section) selectSection(value.section);
}
for (const name of ['overview', 'app', 'themes', 'updates', 'closing', 'debugging', 'report']) byId('nav-' + name).onclick = () => selectSection(name, true);
byId('automatic').onchange = () => {
  byId('update-frequency').disabled = !byId('automatic').checked;
  post('save-settings', {settings:{automatic:byId('automatic').checked}});
};
byId('update-frequency').onchange = () => post('save-settings', {settings:{updateFrequency:byId('update-frequency').value}});
byId('close-behavior').onchange = () => post('save-settings', {settings:{closeBehavior:byId('close-behavior').value}});

let debugSettings = null;
function showDebugging() {
  if (!debugSettings) return;
  const app = themeScope === 'app';
  const state = app ? debugSettings.app : debugSettings.all;
  byId('debug-follow-row').hidden = !app;
  byId('debug-follow').checked = state.followGlobal;
  byId('debug-enabled').checked = state.enabled;
  byId('debug-enabled').disabled = app && state.followGlobal;
  const categories = app ? debugSettings.categories || [] : [];
  byId('debug-enabled').closest('p').hidden = categories.length > 0;
  const rows = [];
  if (categories.length) {
    const selected = categories.filter(item => item.enabled).length;
    for (const item of [{id:'all',label:'All',enabled:selected === categories.length,
      mixed:selected > 0 && selected < categories.length},...categories]) {
      const row = document.createElement('p'), label = document.createElement('label');
      const checkbox = document.createElement('input'); checkbox.type = 'checkbox';
      checkbox.checked = item.enabled; checkbox.indeterminate = !!item.mixed;
      checkbox.onchange = () => post('save-debugging-category',{category:item.id,value:checkbox.checked});
      label.append(checkbox,document.createTextNode(item.label)); row.append(label); rows.push(row);
      if (item.id === 'all') rows.push(document.createElement('hr'));
    }
  }
  byId('debug-categories').replaceChildren(...rows);
  byId('debug-path').textContent = 'Logs: ' + debugSettings.directory + '/' + (app ? debugSettings.owner.id : '<app>') + '/application.log';
}
byId('debug-enabled').onchange = () => post('save-debugging', {scope:themeScope,value:byId('debug-enabled').checked});
byId('debug-follow').onchange = () => post('save-debugging', {scope:'app',value:byId('debug-follow').checked ? null : byId('debug-enabled').checked});

function showBackgroundApps(apps) {
  backgroundApps = apps;
  const presentation = JSON.stringify(apps);
  if (presentation === backgroundPresentation) return;
  backgroundPresentation = presentation;
  const rows = apps.map(app => {
    const row = document.createElement('div'); row.className = 'background-app';
    const name = document.createElement('span'); name.textContent = app.title + (app.version ? ' · v' + app.version : '');
    row.append(name);
    for (const [label, action] of [['Show', 'show-background'], ['Quit', 'quit-background']]) {
      const button = document.createElement('button'); button.type = 'button'; button.textContent = label;
      button.setAttribute('aria-label', label + ' ' + app.title);
      button.onclick = () => post(action, {key:app.key}); row.append(button);
    }
    return row;
  });
  byId('background-apps').replaceChildren(...rows);
  byId('background-empty').hidden = apps.length > 0;
  byId('quit-all-background').disabled = !apps.length;
}
byId('quit-all-background').onclick = () => {
  confirmedBackgroundKeys = backgroundApps.map(app => app.key);
  byId('quit-background-names').replaceChildren(...backgroundApps.map(app => {
    const name = document.createElement('li'); name.textContent = app.title + (app.version ? ' · v' + app.version : ''); return name;
  }));
  byId('quit-background-dialog').showModal();
};
byId('cancel-quit-background').onclick = () => byId('quit-background-dialog').close();
byId('confirm-quit-background').onclick = () => {
  const keys = confirmedBackgroundKeys;
  byId('quit-background-dialog').close();
  post('quit-all-background', {keys});
};
byId('quit-background-dialog').addEventListener('close', () => { confirmedBackgroundKeys = []; });


const appSettingRows = new Map();
let settingsShiftHeld = false;
function settingsModifier(event) {
  settingsShiftHeld = !!event.shiftKey;
  for (const entry of appSettingRows.values()) if (entry.control)
    entry.control.disabled = entry.row.enabled === false && !(entry.row.enableWithShift && settingsShiftHeld);
}
document.addEventListener('keydown',settingsModifier);
document.addEventListener('keyup',settingsModifier);
window.addEventListener('blur',() => settingsModifier({shiftKey:false}));
window.settingsAppReceive = ({title, rows, error}) => {
  if (error) notice(error,true);
  byId('nav-app').hidden = !rows.length;
  byId('app-tab-title').textContent = title;
  byId('app-heading-title').textContent = title;
  const present = new Set();
  for (const row of rows) {
    present.add(row.id);
    let entry = appSettingRows.get(row.id);
    if (!entry || entry.type !== row.type) {
      entry?.wrapper.remove();
      const wrapper = document.createElement('div');
      wrapper.className = 'app-setting-row';
      wrapper.dataset.type = row.type;
      const label = document.createElement('label'); wrapper.append(label);
      const text = document.createElement('span'); label.append(text);
      let control;
      if (row.type !== 'label') {
        control = document.createElement(row.type === 'choice' ? 'select' : row.type === 'button' ? 'button' : 'input');
        control.id = 'app-setting-' + row.id;
        label.htmlFor = control.id;
        if (row.type === 'check') { control.type = 'checkbox'; label.prepend(control); }
        else wrapper.append(control);
        if (row.type === 'text') { control.type = 'text'; control.maxLength = row.maxLength || 4096; }
        const change = () => post('app-setting', {id:row.id,value:row.type === 'check' ? control.checked : row.type === 'button' ? !!row.enableWithShift && settingsShiftHeld : control.value});
        if (row.type === 'button') { label.hidden = true; control.onclick = change; }
        else control.onchange = change;
      }
      entry = {wrapper,text,control,type:row.type}; appSettingRows.set(row.id,entry);
    }
    entry.row = row;
    entry.wrapper.classList.toggle('align-end', row.align === 'end');
    entry.wrapper.classList.toggle('app-setting-heading', row.heading === true);
    entry.text.textContent = row.label;
    if (row.description && !entry.description) {
      const description = document.createElement('div');
      description.className = 'app-setting-description muted';
      description.id = 'app-setting-description-' + row.id;
      entry.wrapper.append(description);
      entry.control?.setAttribute('aria-describedby', description.id);
      entry.description = description;
    }
    if (entry.description) {
      entry.description.textContent = row.description || '';
      entry.description.hidden = !row.description;
    }
    if (entry.control) {
      const control = entry.control;
      control.disabled = row.enabled === false && !(row.enableWithShift && settingsShiftHeld);
      if (row.type === 'button') control.textContent = row.label;
      if (row.type === 'choice') {
        const options = JSON.stringify(row.options);
        if (options !== entry.options) {
          control.replaceChildren(...row.options.map(item => {
            const option = document.createElement('option'); option.value = item.value;
            option.textContent = item.label; option.disabled = item.enabled === false; return option;
          })); entry.options = options;
        }
      }
      if (row.type === 'check') control.checked = !!row.value;
      else if (row.type !== 'button' && document.activeElement !== control) control.value = row.value ?? '';
    }
    const inlineParent = row.inlineWith && present.has(row.inlineWith) && appSettingRows.get(row.inlineWith);
    entry.wrapper.classList.toggle('app-setting-inline', !!inlineParent);
    const parent = inlineParent ? inlineParent.wrapper : byId('app-setting-rows');
    if (entry.wrapper.parentElement !== parent) parent.append(entry.wrapper);
  }
  for (const [id, entry] of appSettingRows) if (!present.has(id)) { entry.wrapper.remove(); appSettingRows.delete(id); }
  if (!rows.length && currentSection === 'app') selectSection('overview');
};

for (const action of ['sign-in','submit','diagnose']) byId('report-' + action).onclick = () =>
  post('report-action',{name:action,description:byId('report-description').value});
byId('report-as-user').onchange = e => post('report-action',{name:'as-user',value:e.target.checked});
byId('report-description').oninput = event => {
  reportDraftEdited = true;
  post('report-action',{name:'description',value:event.target.value});
};
byId('report-link').onclick = e => { e.preventDefault(); post('report-action',{name:'open'}); };
