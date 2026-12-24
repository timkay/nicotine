import { runtimeVersion } from './runtime-version.js';

function htmlText(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

// Embed this reviewed handler unchanged. App metadata goes into escaped HTML,
// never executable source. No bridge calls, filesystem or network access.
function installAbout() {
  // Give every modal dialog the same cancellable dismissal as Escape.
  document.addEventListener('click', event => {
    const modal = event.target;
    if (!(modal instanceof HTMLDialogElement) || !modal.matches(':modal')) return;
    const bounds = modal.getBoundingClientRect();
    if (event.clientX >= bounds.left && event.clientX <= bounds.right &&
        event.clientY >= bounds.top && event.clientY <= bounds.bottom) return;
    if (modal.dispatchEvent(new Event('cancel', {cancelable: true}))) modal.close();
  });
  const dialog = document.getElementById('nicotine-about');
  for (const slot of document.querySelectorAll('[data-nicotine-version]'))
    slot.textContent = 'Version ' + dialog.dataset.version;
  document.addEventListener('click', event => {
    const button = event.target.closest('[data-nicotine-about], [data-nicotine-about-close]');
    if (!button) return;
    event.stopImmediatePropagation();
    if (button.hasAttribute('data-nicotine-about-close')) { dialog.close(); return; }
    const menu = button.closest('[role="menu"], #menu, #app-menu');
    if (menu) menu.hidden = true;
    for (const toggle of document.querySelectorAll('#menu-button, #menu-toggle'))
      toggle.setAttribute('aria-expanded', 'false');
    dialog.showModal();
  }, true);
  document.addEventListener('keydown', event => {
    // Keep browser defaults (including Escape), but not app shortcuts behind
    // the modal dialog.
    if (dialog.open) event.stopImmediatePropagation();
  }, true);
}

export function aboutDocument(html, title, version, privacyURL = '') {
  if (html === null) return null;
  const contents = `<style>
    #nicotine-about { box-sizing: border-box; width: min(380px, 90vw); max-height: 90vh;
      padding: 24px; border: 1px solid #637082; border-radius: 10px;
      background: #19212b; color: #e4eaf2; font: 14px system-ui; overflow: auto; }
    #nicotine-about::backdrop { background: #0008; }
    #nicotine-about h2 { margin: 0 0 16px; font-size: 20px; }
    #nicotine-about p { user-select: text; overflow-wrap: anywhere; }
    #nicotine-about a { color: #91bfff; }
    #nicotine-about button { cursor: pointer; padding: 6px 14px; border: 1px solid #637082;
      border-radius: 5px; background: #283646; color: inherit; font: inherit; }
  </style>
  <dialog id="nicotine-about" data-version="${htmlText(version)}" aria-labelledby="nicotine-about-title">
    <h2 id="nicotine-about-title">${htmlText(title)}</h2>
    <p>Nicotine v${htmlText(runtimeVersion)} · App v${htmlText(version)}</p>
    <p>By Tim Kay · Thing Control</p>
    ${privacyURL ? `<p><a href="${htmlText(privacyURL)}">Privacy Policy</a></p>` : ''}
    <button type="button" data-nicotine-about-close autofocus>Close</button>
  </dialog>
  <script>(${installAbout.toString()})();</script>`;
  return /<\/body\s*>/i.test(html) ? html.replace(/<\/body\s*>/i, contents + '</body>') : html + contents;
}
