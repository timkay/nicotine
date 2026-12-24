import { updateCatalog } from './policy.js';
import { selectUpdate } from './selection.js';
import { runtimeVersion } from '../runtime-version.js';
import { fullApp } from './full-app.js';
import { desktopStoreChannel } from './desktop-store.js';
import { CatalogCache } from './catalog.js';
import { download } from './http.js';
import { WindowProcess } from '../window-process/adapter.js';

export async function runWorker(store, requested = false, force = requested, reinstall = false, token = '') {
  const started = Date.now();
  let sequence;
  const finish = result => {
    if (sequence === undefined) store.write('result', result);
    else store.publishCheckResult(result, sequence);
    if (token) store.finishOperation(token, result, owner => {
      try {
        const start = new WindowProcess().startTime(owner.pid);
        return start === undefined || start === owner.startTime;
      } catch (_) { return true; } // An unavailable process query is not proof of exit.
    });
  };
  try {
    sequence = store.beginAvailability();
    const source = updateCatalog(store.metadata);
    let catalog = null;
    try { catalog = await new CatalogCache(source).get(download, {force}); }
    catch (error) {
      if (error.status !== 404) throw error;
    }
    const {full, release:storeUpdate} = catalog === null
      ? {full:null, release:null}
      : selectUpdate(catalog, store.metadata, {
        platform:nicotine.platform, runtimeVersion, source, fullApp,
        channel:desktopStoreChannel ? {channel:desktopStoreChannel} : null,
      });
    store.publishAvailability(full, storeUpdate, started, sequence);
    if (reinstall && !full && !storeUpdate)
      throw Error('No current or newer published build is available for this app.');
    if (full && requested) {
      const installer = new fullApp.FullAppStore(store);
      if (!installer.verify(full)) installer.install(full, download(full.url, full.bytes));
      store.write('full-ready', {sha256:full.sha256, sequence});
    }
    finish({finished: Date.now(), error: null,
      ...(full && requested ? {downloaded:full.sha256} : {})});
  } catch (error) {
    finish({finished: Date.now(), error: error.message});
  }
}
