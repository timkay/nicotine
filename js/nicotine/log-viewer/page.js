(() => {
  const byId = id => document.getElementById(id);
  const output = byId('entries'), category = byId('category');
  let allText = '', displayedText = '', paused = false, noticeTimer;
  function host(action) {
    const message = JSON.stringify({action});
    if (window.Nicotine?.postMessage) window.Nicotine.postMessage(message);
    else if (window.webkit?.messageHandlers?.windowAction) window.webkit.messageHandlers.windowAction.postMessage(message);
    else window.chrome?.webview?.postMessage(message);
  }
  function notice(text) {
    clearTimeout(noticeTimer);
    byId('notice').textContent = text;
    noticeTimer = setTimeout(() => { byId('notice').textContent = ''; }, 2500);
  }
  function render() {
    const follow = output.scrollTop + output.clientHeight >= output.scrollHeight - 8;
    const selected = category.value, categories = new Set();
    const rows = displayedText.split('\n').filter(Boolean).map(line => {
      let name = 'Other';
      try {
        const entry = JSON.parse(line);
        if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
          name = [entry.category, entry.level].find(value => typeof value === 'string' && value) || 'General';
        }
      } catch (_) { /* Retain incomplete lines in Other. */ }
      categories.add(name);
      return {line, category:name};
    });
    const names = [...categories].sort();
    if (category.options.length !== names.length + 1 || names.some((name, i) => category.options[i + 1].value !== name)) {
      category.replaceChildren(new Option('All', ''), ...names.map(name => new Option(name, name)));
      category.value = categories.has(selected) ? selected : '';
    }
    const lines = rows.filter(row => !category.value || row.category === category.value);
    output.textContent = lines.map(row => row.line).join('\n');
    byId('empty').hidden = lines.length > 0;
    if (follow) output.scrollTop = output.scrollHeight;
  }
  window.logReceive = message => {
    const updated = typeof message.text === 'string';
    if (updated) allText = message.text;
    if ((updated && !paused) || message.cleared) { displayedText = allText; render(); }
    if (message.cleared) notice('Cleared');
    if (message.error) notice(message.error);
  };
  category.onchange = render;
  byId('pause').onclick = () => {
    paused = !paused;
    const button = byId('pause');
    button.setAttribute('aria-pressed', String(paused));
    button.title = paused ? 'Resume display' : 'Pause display';
    button.setAttribute('aria-label', button.title);
    button.querySelector('path').setAttribute('d', paused ? 'M7 4l13 8-13 8z' : 'M8 4v16M16 4v16');
    if (!paused) { displayedText = allText; render(); }
  };
  byId('copy').onclick = () => {
    // Copy runs synchronously in the user's gesture, including in WebViews
    // without navigator.clipboard permissions. Filters and Pause never trim it.
    const buffer = byId('copy-buffer');
    const previous = document.activeElement;
    buffer.value = allText; buffer.focus(); buffer.select();
    let copied = false;
    try { copied = document.execCommand('copy'); }
    catch { /* Some WebViews throw when clipboard access is denied. */ }
    finally { buffer.value = ''; previous?.focus(); }
    notice(copied ? 'Copied' : 'Could not copy logs');
  };
  byId('clear').onclick = () => host('clear');
  host('ready');
})();
