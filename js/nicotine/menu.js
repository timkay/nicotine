import { settingsMenuDocument } from './settings/menu.js';
import { menuLabels } from './menu-model.js';

// Checkable items keep their labels and state in the app. The framework owns
// their presentation, including the visible empty box in the off state.
function installQuitMenu(title, labels) {
  const exits = '[data-native-menu] [data-action="quit"], [data-native-menu] [data-action="quit-app"], [data-native-menu] #quit';
  function dismissMenus() {
    for (const menu of document.querySelectorAll('[data-native-menu]')) menu.hidden = true;
    for (const button of document.querySelectorAll('[data-native-menu-button]')) button.setAttribute('aria-expanded', 'false');
  }
  window.nicotineDismissMenus = dismissMenus;
  for (const menu of document.querySelectorAll('[data-native-menu]')) {
    const toggle = document.querySelector('[data-native-menu-button]');
    if (toggle) {
      const place = () => {
        if (menu.hidden || !toggle.getClientRects().length) return;
        const button = toggle.getBoundingClientRect();
        const width = document.documentElement.clientWidth;
        const height = document.documentElement.clientHeight;
        const popup = menu.getBoundingClientRect();
        const left = (button.left + button.right) / 2 < width / 2 ? button.left : button.right - popup.width;
        const top = button.bottom + popup.height <= height || height - button.bottom >= button.top
          ? button.bottom : button.top - popup.height;
        menu.style.setProperty('--menu-left', Math.max(0, Math.min(left, width - popup.width)) + 'px');
        menu.style.setProperty('--menu-top', Math.max(0, Math.min(top, height - popup.height)) + 'px');
      };
      menu.setAttribute('data-anchored-menu', '');
      new MutationObserver(place).observe(menu, {attributes:true, attributeFilter:['hidden']});
      const resize = new ResizeObserver(place);
      resize.observe(toggle); resize.observe(menu);
      window.addEventListener('resize', place);
      document.addEventListener('scroll', place, true);
      place();
    }
    for (const button of menu.querySelectorAll('button')) {
      const action = button.dataset.action || button.id;
      const command = action === 'top' ? 'topmost' : action;
      if (['topmost', 'startup'].includes(command)) {
        button.textContent = labels[command];
        button.setAttribute('role', 'menuitemcheckbox');
        if (!button.hasAttribute('aria-checked')) button.setAttribute('aria-checked', 'false');
      }
    }
    // Apps still own the action and the resulting checked state. Restore the
    // popup only for a checkable action invoked from an already-open menu.
    menu.addEventListener('click', event => {
      const button = event.target.closest?.('button');
      if (!button || button.disabled || menu.hidden) return;
      const keepOpen = button.getAttribute('role') === 'menuitemcheckbox';
      queueMicrotask(() => {
        menu.hidden = !keepOpen;
        for (const toggle of document.querySelectorAll('[data-native-menu-button]'))
          toggle.setAttribute('aria-expanded', String(keepOpen));
      });
    }, true);
  }
  document.addEventListener('pointerdown', event => {
    if (event.target.closest?.('[data-native-menu], [data-native-menu-button]')) return;
    dismissMenus();
  }, true);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') dismissMenus();
  });
  window.addEventListener('blur', dismissMenus);
  for (const button of document.querySelectorAll(exits)) button.textContent = 'Quit ' + title;
  document.addEventListener('click', event => {
    const button = event.target.closest?.(exits);
    if (!button) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    button.closest('[data-native-menu]').hidden = true;
    document.querySelector('[data-native-menu-button]')?.setAttribute('aria-expanded', 'false');
    if (window.webkit?.messageHandlers?.windowAction) window.webkit.messageHandlers.windowAction.postMessage('nicotine-window:quit');
    else window.chrome?.webview?.postMessage('nicotine-window:quit');
  }, true);
}

export function menuDocument(html, title = '') {
  if (html === null) return null;
  const icon = '<svg aria-hidden="true" focusable="false" viewBox="0 0 20 20" style="display:block;width:20px;height:20px;flex:none"><path d="M3 4h14M3 10h14M3 16h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  html = html.replace(/(<button\b[^>]*\bdata-native-menu-button\b[^>]*>)[\s\S]*?(<\/button\s*>)/gi,
    (_button, opening, closing) => opening + icon + closing);
  const style = `<style data-nicotine-menu>
    html [data-native-menu-button] {
      display: inline-flex; align-items: center; justify-content: center;
      width: 32px; height: 32px; min-width: 32px; padding: 0 !important;
      border: 1px solid var(--theme-border, #aaa) !important; border-radius: 6px; box-shadow: none !important;
      font-size: 0 !important; cursor: pointer;
      background: var(--theme-surface, #fff) !important; color: var(--theme-text, currentColor) !important;
    }
    html[data-nicotine-theme] [data-native-menu-button]:hover {
      background: color-mix(in srgb, var(--theme-text) 9%, transparent) !important;
    }
    html [data-native-menu] {
      min-width: 220px; padding: 5px; border-radius: 9px;
      background: var(--theme-surface, #fff); color: var(--theme-text, #222);
      border: 1px solid var(--theme-border, #ccc); box-shadow: 0 8px 24px #0002;
      font: 13px/1.4 system-ui, sans-serif;
    }
    html [data-anchored-menu] {
      position: fixed !important; inset: var(--menu-top, 0px) auto auto var(--menu-left, 0px) !important;
      box-sizing: border-box; max-width: 100vw; min-width: min(220px, 100vw); max-height: 100vh; overflow-y: auto;
    }
    html[data-nicotine-theme] [data-native-menu] > button {
      display: block; width: 100%; min-height: 30px; margin: 0;
      padding: 5px 10px 5px 32px; border: 0 !important; border-radius: 5px;
      text-align: left; font: inherit; background: transparent !important;
      box-shadow: none; position: relative;
    }
    html[data-nicotine-theme] [data-native-menu] > button:hover:not(:disabled) {
      background: color-mix(in srgb, var(--theme-text) 9%, transparent) !important;
    }
    html [data-native-menu][hidden], html [data-native-menu] [hidden] { display: none !important; }
    [data-native-menu] > button:disabled { opacity: .45; }
    [data-native-menu] > hr { border: 0; border-top: 1px solid var(--theme-border, #ccc); margin: 5px 7px; }
    html [data-native-menu] [role="menuitemcheckbox"]::before {
      position: absolute; left: 9px; top: 8px; margin: 0;
    }
    [role="menuitemcheckbox"]::before {
      content: ''; display: inline-block; box-sizing: border-box;
      width: 1em; height: 1em; margin-right: .65em; vertical-align: -.1em;
      border: 1px solid currentColor; border-radius: 2px;
      line-height: .8em; text-align: center;
    }
    [role="menuitemcheckbox"][aria-checked="true"]::before { content: '✓'; }
  </style>`;
  html = /<\/head\s*>/i.test(html) ? html.replace(/<\/head\s*>/i, style + '</head>') : style + html;
  if (title && !html.includes('<script data-nicotine-quit-menu>')) {
    const script = '<script data-nicotine-quit-menu>(' + installQuitMenu.toString() + ')(' + JSON.stringify(title).replaceAll('<', '\\u003c') + ', ' + JSON.stringify(menuLabels) + ');</script>';
    html = /<\/body\s*>/i.test(html) ? html.replace(/<\/body\s*>/i, () => script + '</body>') : html + script;
  }
  return settingsMenuDocument(html);
}

export function drawMenuCheckbox(drawing, x, y, checked, color = 'ffffff') {
  drawing.rectangle(x, y, 10.0, 10.0);
  drawing.color(color);
  drawing.stroke(1.0);
  if (checked) {
    drawing.line(x + 2.0, y + 5.0, x + 5.0, y + 8.0, 1.5, color);
    drawing.line(x + 5.0, y + 8.0, x + 9.0, y + 2.0, 1.5, color);
  }
}
