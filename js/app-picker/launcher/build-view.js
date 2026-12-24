// The build toggle belongs to Launcher; shared app pickers retain their UI.
const receiveLauncher = window.launcherReceive;
let developmentFolderInput;
function prepareDevelopmentFolder() {
  const button = document.createElement('button');
  button.textContent = 'Development folder…';
  const dialog = document.createElement('dialog');
  const form = document.createElement('form');
  const label = document.createElement('label');
  label.textContent = 'Nicotine development folder ';
  developmentFolderInput = document.createElement('input');
  developmentFolderInput.type = 'text';
  developmentFolderInput.required = true;
  developmentFolderInput.spellcheck = false;
  developmentFolderInput.autocomplete = 'off';
  const save = document.createElement('button');
  save.textContent = 'Use folder';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.textContent = 'Cancel';
  cancel.onclick = () => dialog.close();
  label.append(developmentFolderInput);
  form.append(label, save, cancel);
  dialog.append(form);
  document.body.append(dialog);
  button.onclick = () => dialog.showModal();
  form.onsubmit = event => {
    event.preventDefault();
    dialog.close();
    post('development-folder', {path:developmentFolderInput.value});
  };
  document.getElementById('menu').append(button);
}
window.launcherReceive = message => {
  receiveLauncher(message);
  if (!message.localBuild) return;
  let input = document.getElementById('local-build');
  if (!input) {
    prepareDevelopmentFolder();
    const label = document.createElement('label');
    label.title = 'Apps found in local nicotine/build/ rather than cloud';
    label.style.cssText = 'display:inline-flex;align-items:center;gap:5px;white-space:nowrap;font-size:13px';
    input = document.createElement('input'); input.type = 'checkbox'; input.id = 'local-build';
    input.onchange = () => post('build', {enabled:input.checked});
    label.append(input, document.createTextNode('dev'));
    document.querySelector('.header-actions').prepend(label);
  }
  input.checked = message.localBuild.enabled;
  if (message.localBuild.available !== undefined) input.disabled = !message.localBuild.available;
  if (message.localBuild.root !== undefined) developmentFolderInput.value = message.localBuild.root;
};
