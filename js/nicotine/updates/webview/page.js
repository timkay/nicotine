// Shared local-page update dialog. The host owns policy, downloads and links.
(() => {
  const embedded = document.getElementById('settings-app-updates');
  const post = action => {
    const message = 'nicotine-update:' + action;
    if (window.webkit?.messageHandlers?.windowAction) window.webkit.messageHandlers.windowAction.postMessage(message);
    else window.chrome?.webview?.postMessage(message);
  };
  const element = (tag, text, parent) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    parent?.append(node);
    return node;
  };
  const style = element('style', '', document.head);
  style.textContent = `
    [data-nicotine-updates][hidden] {display:none!important;}
    [data-update-attention]:not([data-update-attention=""]) {position:relative;
      color:var(--theme-accent,Highlight)!important;}
    button:is([data-update-menu-toggle],[data-nicotine-updates])[data-update-attention]:not([data-update-attention=""])::after {
      content:"";position:absolute;right:3px;top:3px;width:8px;height:8px;
      border-radius:50%;background:#d88a00;border:1px solid var(--theme-surface,Canvas);}
    button[data-nicotine-updates] {padding-right:28px!important;}
    button[data-nicotine-updates][data-update-attention]:not([data-update-attention=""])::after {
      top:50%;right:10px;transform:translateY(-50%);}
    #nicotine-updates { box-sizing:border-box; width:420px; max-width:calc(100vw - 24px); max-height:none;
      overflow:visible; padding:14px; border:1px solid var(--theme-border,#888); border-radius:12px;
      background:var(--theme-surface,Canvas); color:var(--theme-text,CanvasText); font:13px system-ui,sans-serif; }
    #nicotine-updates summary {cursor:pointer;}
    #nicotine-updates::backdrop { background:#0006; }
    #nicotine-updates .update-heading { display:flex; align-items:center; justify-content:space-between; gap:12px; margin-bottom:10px; }
    #nicotine-updates h2 { font-size:18px; margin:0; }
    #nicotine-updates label { display:flex; align-items:center; gap:8px; margin:6px 0; }
    #nicotine-updates input { width:auto; margin:0; }
    #nicotine-updates p { margin:4px 0; line-height:1.35; }
    #nicotine-updates .update-detail { color:var(--theme-muted,GrayText); font-size:13px; }
    #nicotine-updates a { color:var(--theme-accent,LinkText); overflow-wrap:anywhere; }
    #nicotine-updates .update-check, #nicotine-updates .update-offer {
      display:flex; align-items:center; gap:12px; margin:10px 0; }
    #nicotine-updates .update-check button, #nicotine-updates .update-offer button { flex:none; }
    #nicotine-updates .update-offer {
      width:fit-content; max-width:100%; box-sizing:border-box; gap:20px;
      padding:10px 12px; border:1px solid var(--theme-border,GrayText); border-radius:8px; min-height:72px; }
    #nicotine-updates .update-offer[data-available="true"] {
      border-color:#d88a00; background:color-mix(in srgb,#d88a00 9%,transparent); }
    #nicotine-updates .update-versions { width:230px; min-width:0; overflow-wrap:anywhere; }
    #nicotine-updates .update-offer [role=status] { font-size:1.1em; font-weight:600; }
    #nicotine-updates [data-available="true"] [role=status]::before {
      content:""; display:inline-block; width:8px; height:8px; margin-right:8px;
      vertical-align:middle; border-radius:50%; background:#d88a00; }
    #nicotine-updates .update-offer button {
      background:var(--theme-text,CanvasText)!important; color:var(--theme-surface,Canvas)!important;
      border-color:transparent!important; font-weight:600; padding:8px 14px; border-radius:6px; }
    #nicotine-updates .update-offer button[hidden] { display:block!important; visibility:hidden; }
    #nicotine-updates button { appearance:none; font:inherit; padding:6px 10px; cursor:pointer;
      border:1px solid var(--theme-border,#888); border-radius:4px;
      background:var(--theme-control,ButtonFace); color:var(--theme-text,ButtonText); }
    #nicotine-updates button:hover:not(:disabled) { filter:brightness(.94); }
    #nicotine-updates button:focus-visible { outline:2px solid var(--theme-accent,Highlight); outline-offset:2px; }
    #nicotine-updates button:disabled { cursor:default; opacity:.5; }
    #nicotine-updates .update-dismiss { background:transparent; border:0; font-size:22px; padding:0 4px; }
    #nicotine-updates [role=alert] { color:var(--theme-error,#b33); overflow-wrap:anywhere; }
  `;
  const dialog = element(embedded ? 'section' : 'dialog', '', embedded || document.body);
  dialog.id = 'nicotine-updates';
  if (embedded) {
    style.textContent += `
      #settings-app-updates #nicotine-updates {width:auto;max-width:none;padding:0 0 24px;
        margin-bottom:24px;border:0;border-bottom:1px solid var(--theme-border,#888);
        border-radius:0;background:transparent;color:inherit;font:inherit;}
      #settings-app-updates .update-heading {display:none;}
    `;
  }
  dialog.setAttribute('aria-labelledby', 'nicotine-updates-title');
  const heading = element('div', '', dialog); heading.className = 'update-heading';
  element('h2', 'Updates', heading).id = 'nicotine-updates-title';
  const close = element('button', '×', heading); close.className = 'update-dismiss';
  close.type = 'button'; close.setAttribute('aria-label', 'Close'); close.onclick = () => dialog.close();
  const preferences = element('label', '', dialog);
  element('span', 'Automatically check for updates', preferences);
  const automatic = element('select', '', preferences);
  automatic.setAttribute('aria-label', 'Automatically check for updates');
  for (const [value, title] of [['global','Use global setting'], ['on','On'], ['off','Off']]) {
    const option = element('option', title, automatic); option.value = value;
  }
  automatic.onchange = () => post('automatic-' + automatic.value);
  window.nicotineUpdateScope = scope => { preferences.hidden = !!embedded && scope !== 'app'; };
  if (embedded) preferences.hidden = true;

  const checkRow = element('div', '', dialog); checkRow.className = 'update-check';
  const check = element('button', 'Check now', checkRow); check.type = 'button'; check.disabled = true;
  check.onclick = () => post('check-updates');
  const checked = element('p', 'Last checked: Never', checkRow); checked.className = 'update-detail';
  const offer = element('div', '', dialog); offer.className = 'update-offer';
  const versions = element('div', '', offer); versions.className = 'update-versions';
  const status = element('p', '', versions); status.setAttribute('role', 'status');
  const installed = element('p', 'Installed version: —', versions); installed.className = 'update-detail';
  const error = element('p', '', dialog); error.setAttribute('role', 'alert'); error.hidden = true;
  const details = element('details', '', dialog);
  element('summary', 'Details', details);
  const runtime = element('p', '', details);
  const delivery = element('p', '', details); delivery.className = 'update-detail';
  const sourceLine = element('p', '', details); sourceLine.className = 'update-detail';
  sourceLine.append('Source: ');
  const source = element('a', '', sourceLine);
  source.href = '#'; source.onclick = event => { event.preventDefault(); post('open-source'); };
  const update = element('button', 'Update', offer);
  update.type = 'button';
  update.hidden = true;
  update.onclick = () => {
    if (!update.hidden && !update.disabled) post('update-now');
  };
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX >= bounds.left && event.clientX <= bounds.right && event.clientY >= bounds.top && event.clientY <= bounds.bottom) return;
    if (dialog.dispatchEvent(new Event('cancel', {cancelable:true}))) dialog.close();
  });
  const menu = document.querySelector('[data-native-menu], #menu');
  window.nicotineOpenUpdates = () => {
    if (menu) menu.hidden = true;
    document.querySelector('[data-native-menu-button], #menu-button')?.setAttribute('aria-expanded', 'false');
    if (window.nicotineUpdatesInSettings) post('updates');
    else if (!embedded && !dialog.open) dialog.showModal();
  };
  let menuEntry;
  const menuToggle = document.querySelector('[data-native-menu-button], #menu-button, #menu-toggle');
  if (menu && !embedded) {
    menuEntry = menu.querySelector('[data-nicotine-updates]');
    if (!menuEntry) {
      menuEntry = document.createElement('button');
      menuEntry.type = 'button';
      menuEntry.dataset.nicotineUpdates = '';
      menuEntry.hidden = true;
      menu.insertBefore(menuEntry, menu.querySelector('[data-nicotine-about]'));
    }
    if (menuEntry) menuEntry.onclick = window.nicotineOpenUpdates;
  }
  window.nicotineApplyUpdates = state => {
    if (!embedded) {
      const attention = state.version ? (state.ready ? 'ready' : 'available') : '';
      const label = 'Update available…';
      if (menuEntry) { menuEntry.textContent = label; menuEntry.dataset.updateAttention = attention; menuEntry.hidden = !attention; }
      if (menuToggle) {
        menuToggle.dataset.updateMenuToggle = '';
        menuToggle.dataset.updateAttention = attention;
        menuToggle.setAttribute('aria-label', attention ? 'Application menu — ' + label.replace('…', '') : 'Application menu');
        menuToggle.title = attention ? label.replace('…', '') : 'Application menu';
      }
    }
    if (embedded) {
      embedded.hidden = false;
      document.getElementById('heading-updates').textContent = 'Updates for ' + (state.title || 'this app');
    }
    automatic.disabled = state.enabled === false;
    automatic.value = state.followGlobal !== false ? 'global' : state.automatic !== false ? 'on' : 'off';
    installed.textContent = 'Installed version: ' + (state.installed || '—');
    runtime.textContent = 'Nicotine v' + (state.runtime || '—');
    delivery.textContent = state.version ? state.updateKind === 'website'
      ? 'Website update — downloads the Android package.'
      : state.updateKind === 'store'
      ? 'Store update — opens the app’s store listing.'
      : state.updateKind === 'msix'
      ? 'Windows package update — runtime v' + state.nextRuntime + '.'
      : state.updateKind === 'pkg'
      ? 'macOS package update — opens the system installer.'
      : state.updateKind === 'full'
      ? 'Full app update — runtime v' + state.nextRuntime + ' and app bundle'
      : 'App bundle update — keeps the current runtime' : '';
    delivery.hidden = !state.version;
    source.textContent = state.source ? new URL(state.source).hostname : 'Not configured';
    sourceLine.hidden = !state.source;
    const date = state.lastChecked ? new Date(state.lastChecked) : null;
    checked.textContent = 'Last checked: ' + (date && !Number.isNaN(date.getTime()) ? date.toLocaleString() : 'Never');
    error.textContent = state.error || ''; error.hidden = !state.error;
    check.disabled = state.busy === true || state.enabled === false;
    offer.dataset.available = String(!!state.version);
    update.textContent = state.playBuild ? 'Open Google Play' : 'Update';
    update.hidden = !state.version && !state.playBuild;
    update.disabled = update.hidden || !!state.busy || state.enabled === false;
    status.textContent = state.restarting ? 'Restarting the app to apply the update…' : state.busy ? 'Checking…'
      : state.playBuild ? (state.version ? 'Published on Google Play — v' + state.version
        : 'Check Google Play for updates available to this account.')
      : state.version ? (state.ready ? (state.nextLaunch ? 'Ready for the next launch: v' : 'Ready to update: v') : 'Update available: v') + state.version
      : state.lastChecked && !state.error ? 'This app is up to date.' : '';
  };
  // Subscribe once. App state changes push fresh values, even while closed.
  post('state');
})();
