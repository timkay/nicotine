// Networking stays in the OS WebView; the controller verifies downloaded bytes
// against the catalog hash before saving or executing anything.
let activeDownload;
window.launcherDownload = async request => {
  activeDownload?.abort();
  activeDownload = null;
  if (!request) return;
  const controller = activeDownload = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const url = new URL(request.url, request.base);
    const allowed = url => url.protocol === 'https:' || url.protocol === 'http:' && ['localhost','127.0.0.1'].includes(url.hostname);
    if (!allowed(url)) throw Error('Downloads require HTTPS');
    const response = await fetch(url, {cache:'no-cache', credentials:'omit', signal:controller.signal, referrerPolicy:'no-referrer'});
    if (!response.ok) throw Error('Download failed: HTTP ' + response.status);
    if (!allowed(new URL(response.url)) || url.protocol === 'https:' && !response.url.startsWith('https:')) throw Error('Unsafe download redirect');
    const reader = response.body.getReader();
    const decoder = request.kind === 'catalog' ? new TextDecoder('utf-8', {fatal:true}) : null;
    let catalog = '';
    let received = 0;
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      received += value.length;
      if (received > request.bytes) throw Error('Download exceeds its size limit');
      if (decoder) catalog += decoder.decode(value, {stream:true});
      else {
        for (let start = 0; start < value.length; start += 32768) {
          post('download-chunk', {token:request.token, data:btoa(String.fromCharCode(...value.subarray(start, start + 32768)))});
        }
      }
    }
    if (decoder) {
      post('catalog-result', {token:request.token, text:catalog + decoder.decode()});
    } else {
      if (received !== request.bytes) throw Error('Incomplete app download');
      post('download-complete', {token:request.token});
    }
  } catch (error) {
    if (activeDownload === controller) post('download-error', {token:request.token, error:controller.signal.aborted ? 'Update request timed out or was cancelled.' : String(error.message || error)});
    controller.abort();
  } finally {
    clearTimeout(timer);
    if (activeDownload === controller) activeDownload = null;
  }
};
setInterval(() => post('poll'), 60000);
