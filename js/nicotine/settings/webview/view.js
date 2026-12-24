const byId = id => document.getElementById(id);
const post = (action, values = {}) => {
  const text = JSON.stringify({action, ...values});
  if (window.webkit?.messageHandlers?.windowAction) window.webkit.messageHandlers.windowAction.postMessage(text);
  else window.chrome?.webview.postMessage(text);
};
let draft = validateTheme(defaultTheme), dirty = false, savedThemes = [], themeScope = 'all';
let scopedThemes = {app:null, all:validateTheme(defaultTheme)};
let selectedScope = 'all', currentSection = 'overview', scopeOwner = null;
function applySettingsScope() {
  const appEnabled = !!scopeOwner && ['themes','debugging','updates'].includes(currentSection);
  themeScope = currentSection === 'app' ? 'app' : appEnabled ? selectedScope : 'all';
  byId('settings-scope-wrap').hidden = !scopeOwner;
  byId('settings-scope-app').disabled = !appEnabled && currentSection !== 'app';
  byId('settings-scope-all').disabled = ['overview','app','report'].includes(currentSection);
  byId('settings-scope-wrap').classList.toggle('disabled',['overview','report'].includes(currentSection));
  byId('settings-scope-app-label').textContent = scopeOwner?.title || 'This app';
  byId('settings-scope-app').checked = !['overview','report'].includes(currentSection) && themeScope === 'app';
  byId('settings-scope-all').checked = !['overview','report'].includes(currentSection) && themeScope === 'all';
  if (scopedThemes[themeScope]) {
    draft = validateTheme(scopedThemes[themeScope]); dirty = false; showDraft();
  }
  if (typeof showDebugging === 'function') showDebugging();
  byId('global-update-preferences').hidden = themeScope === 'app';
  window.nicotineUpdateScope?.(themeScope);
}
const system = matchMedia('(prefers-color-scheme: dark)');
function notice(text, error = false) {
  byId('notice').textContent = text;
  byId('notice').classList.toggle('error', error);
}
function updatePreview() {
  const colors = themeColors(draft, system.matches);
  for (const role of roles) {
    byId('preview').style.setProperty('--preview-' + role, colors[role]);
    byId('color-' + role).value = colors[role];
    byId('hex-' + role).value = colors[role];
  }
  const ratio = Math.min(contrast(colors.text, colors.background), contrast(colors.text, colors.surface));
  byId('contrast').textContent = 'Text contrast: ' + ratio.toFixed(1) + ':1' + (ratio < 4.5 ? ' — consider stronger contrast for small text.' : '');
}
function showDraft() {
  const saved = !dirty && draft.mode === 'custom' && savedThemes.some(theme => theme.name === draft.name);
  byId('mode').value = saved ? 'saved:' + draft.name : draft.mode;
  byId('name-row').hidden = draft.mode !== 'custom';
  byId('name').value = draft.name;
  updatePreview();
}
function saveDraft() {
  try { post('apply', {theme: validateTheme(draft), scope:themeScope}); } catch (error) { notice(error.message, true); }
}
function editColor(role, value) {
  if (!/^#[0-9a-f]{6}$/i.test(value)) { notice('Use six-digit hex colors, such as #6549bd.', true); return; }
  // Starting a custom theme copies the complete visible palette first.
  const visible = themeColors(draft, system.matches);
  if (draft.mode !== 'custom' || !draft.defaults) draft.defaults = {...visible};
  draft.colors = {...visible, [role]: value.toLowerCase()};
  draft.mode = 'custom'; dirty = true;
  byId('mode').value = 'custom'; byId('name-row').hidden = false; updatePreview(); saveDraft();
}
for (const role of roles) {
  const row = document.createElement('div'); row.className = 'color-row';
  const label = document.createElement('label'); label.htmlFor = 'color-' + role; label.textContent = role[0].toUpperCase() + role.slice(1);
  const color = document.createElement('input'); color.type = 'color'; color.id = 'color-' + role;
  const hex = document.createElement('input'); hex.type = 'text'; hex.id = 'hex-' + role; hex.maxLength = 7; hex.setAttribute('aria-label', label.textContent + ' hex color');
  color.oninput = () => editColor(role, color.value);
  hex.onchange = () => editColor(role, hex.value);
  row.append(label, color, hex); byId('colors').append(row);
}
function updateSavedThemes(themes) {
  savedThemes = themes;
  for (const option of [...byId('mode').options]) if (option.value.startsWith('saved:')) option.remove();
  for (const theme of themes) {
    const option = document.createElement('option'); option.value = 'saved:' + theme.name; option.textContent = theme.name;
    byId('mode').append(option);
  }
}
window.themeReceive = value => {
  if (typeof receiveSettings === 'function') receiveSettings(value);
  if (value.themes) updateSavedThemes(value.themes);
  if (value.themeScopes) {
    scopedThemes = {app:value.themeScopes.app ? validateTheme(value.themeScopes.app) : null,
      all:validateTheme(value.themeScopes.all)};
    scopeOwner = value.themeScopes.owner;
    applySettingsScope();
  }
  if (value.theme) { draft = validateTheme(value.theme); dirty = false; showDraft(); }
  if (value.themeScope) { scopedThemes[value.themeScope] = validateTheme(value.theme); }
  if (value.exportPath) byId('export-path').value = value.exportPath;
  if (value.exported) byId('export-dialog').close();
  if (value.notice || value.error) notice(value.error || value.notice, Boolean(value.error));
};
// A companion can edit either its launching app's override or the global palette.

for (const scope of document.querySelectorAll('input[name="settings-scope"]')) scope.onchange = () => {
  if (!scope.checked) return;
  selectedScope = scope.value;
  applySettingsScope();
};

byId('mode').onchange = () => {
  const choice = byId('mode').value;
  if (choice.startsWith('saved:')) { draft = validateTheme(savedThemes.find(theme => theme.name === choice.slice(6))); dirty = false; }
  else {
    if (choice === 'custom' && draft.mode !== 'custom') {
      draft.colors = {...themeColors(draft, system.matches)};
      draft.defaults = {...draft.colors};
      draft.name = 'Custom';
    }
    draft.mode = choice; dirty = true;
  }
  showDraft();
  saveDraft();
};
byId('name').oninput = () => { draft.name = byId('name').value; dirty = true; };
byId('name').onchange = saveDraft;
byId('name').onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); saveDraft(); } };
byId('reset').onclick = () => {
  if (draft.mode === 'custom') {
    const saved = savedThemes.find(theme => theme.name === draft.name);
    draft.colors = {...(saved?.defaults || draft.defaults || saved?.colors || draft.colors)};
  }
  dirty = false; showDraft(); saveDraft();
};
byId('import').onclick = () => byId('import-file').click();
byId('import-file').onchange = async event => {
  try {
    const file = event.target.files[0]; if (!file) return;
    if (file.size > 16384) throw Error('Theme files must be smaller than 16 KiB.');
    draft = validateTheme(JSON.parse(await file.text())); dirty = true; showDraft(); saveDraft();
  } catch (error) { notice(error.message, true); }
  finally { event.target.value = ''; }
};
byId('export').onclick = () => byId('export-dialog').showModal();
byId('export-cancel').onclick = () => byId('export-dialog').close();
byId('export-save').onclick = () => {
  try { post('export', {theme: validateTheme(draft), path: byId('export-path').value}); } catch (error) { notice(error.message, true); }
};
system.addEventListener('change', updatePreview);
showDraft();
