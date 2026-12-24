// Browser UI: app metadata is always text, never executable HTML.
const element = id => document.getElementById(id);
const dismissedDescriptions = new Set();
function filterApps() {
  const query = element('search').value.trim().toLocaleLowerCase();
  const apps = [...element('apps').children];
  for (const app of apps) app.hidden = !app.dataset.search.includes(query);
  element('no-results').hidden = !query || apps.some(app => !app.hidden);
}
element('search').oninput = filterApps;
function post(action, fields = {}) {
  const message = JSON.stringify({action, ...fields});
  if (document.documentElement.hasAttribute('data-launcher-tab')) parent.dockLauncherMessage(message);
  else if (window.chrome?.webview) window.chrome.webview.postMessage(message);
  else window.webkit?.messageHandlers?.windowAction?.postMessage(message);
}
window.launcherReceive = message => {
  if (message.apps) {
    element('apps').replaceChildren(...message.apps.map((app, index) => {
      const button = document.createElement('button'); button.className = 'app';
      button.classList.toggle('description-dismissed', dismissedDescriptions.has(app.id));
      button.dataset.search = app.title.toLocaleLowerCase();
      const icon = document.createElement('img'); icon.src = app.icon; icon.alt = '';
      const name = document.createElement('span'); name.className = 'name'; name.textContent = app.title;
      const version = document.createElement('span'); version.className = 'version'; version.textContent = app.version || '';
      const description = document.createElement('span'); description.className = 'description';
      description.textContent = app.description; description.id = 'description-' + index;
      button.setAttribute('aria-describedby', description.id);
      button.append(icon, name, version, description);
      button.onclick = () => {
        dismissedDescriptions.add(app.id);
        button.classList.add('description-dismissed');
        post('open', {id: app.id});
      };
      button.onpointerleave = () => {
        if (!button.matches(':focus-visible')) {
          dismissedDescriptions.delete(app.id);
          button.classList.remove('description-dismissed');
        }
      };
      button.onblur = () => {
        dismissedDescriptions.delete(app.id);
        button.classList.remove('description-dismissed');
      };
      return button;
    }));
    filterApps();
  }
  if (message.settings) {
    const {view, top, startup} = message.settings;
    element('apps').className = view;
    for (const name of ['grid', 'list']) element(name).setAttribute('aria-pressed', String(view === name));
    element('top')?.setAttribute('aria-checked', String(Boolean(top)));
    element('startup')?.setAttribute('aria-checked', String(Boolean(startup)));
  }
  if (message.catalogURL) {
    for (const name of ['refresh','recent','server']) element(name).hidden = false;
    element('catalog-url').value = message.catalogURL;
  }
  if (message.status !== undefined) { element('notice').textContent = message.status; element('notice').hidden = !message.status; }
  if (message.error) { element('notice').textContent = message.error; element('notice').hidden = false; }
};
for (const view of ['grid', 'list']) element(view).onclick = () => post('view', {view});
for (const action of ['top', 'startup', 'quit']) if (element(action)) element(action).onclick = () => post(action);
element('menu-toggle').onclick = () => { element('menu').hidden = !element('menu').hidden; element('menu-toggle').setAttribute('aria-expanded', String(!element('menu').hidden)); };
setTimeout(() => post('ready'), 0);

for (const action of ['refresh','recent']) if (element(action)) element(action).onclick = () => post(action);
element('server').onclick = () => element('server-dialog').showModal();
element('server-form').onsubmit = event => { event.preventDefault(); element('server-dialog').close(); post('catalog-url', {url:element('catalog-url').value}); };
