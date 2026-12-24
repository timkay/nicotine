// Opt-in light dismissal for trusted local WebView documents. Application panes
// keep their own opening controls; aria-controls identifies those controls.
function installDismiss() {
  function dismiss(pane, reason) {
    if (!pane.dispatchEvent(new CustomEvent('nicotine-dismiss', {cancelable: true, detail: {reason}}))) return;
    const controls = [...document.querySelectorAll('[aria-controls]')].filter(control =>
      control.getAttribute('aria-controls').split(/\s+/).includes(pane.id));
    const restoreFocus = reason === 'escape' && pane.contains(document.activeElement);
    pane.hidden = true;
    for (const control of controls) control.setAttribute('aria-expanded', 'false');
    if (restoreFocus) controls.find(control => !control.disabled)?.focus();
  }
  function panes() {
    return [...document.querySelectorAll('[data-nicotine-dismiss]')].filter(pane => !pane.hidden && pane.getClientRects().length);
  }
  document.addEventListener('pointerdown', event => {
    // Modal dialogs own their backdrop; do not dismiss panes behind them.
    if (document.querySelector('dialog:modal')) return;
    const path = event.composedPath();
    for (const pane of panes()) {
      if (path.includes(pane)) continue;
      const opener = path.some(node => node.getAttribute?.('aria-controls')?.split(/\s+/).includes(pane.id));
      if (!opener) dismiss(pane, 'outside');
    }
  }, true);
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog:modal')) return;
    const pane = panes().at(-1);
    if (pane) dismiss(pane, 'escape');
  });
}

export function dismissDocument(html) {
  if (html === null || !html.includes('data-nicotine-dismiss')) return html;
  const script = `<script>(${installDismiss.toString()})();</script>`;
  return /<\/body\s*>/i.test(html) ? html.replace(/<\/body\s*>/i, script + '</body>') : html + script;
}
