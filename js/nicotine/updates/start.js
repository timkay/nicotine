import { applicationDirectory, applicationMetadata } from '../application-context.js';
import { updateLaunch } from './launch.js';
import { runtimeVersion } from '../runtime-version.js';
import { compareVersions } from '../version.js';

// Window packages call this before importing their app. Console apps report
// startup diagnostics through their own stderr writer.
export async function runInstalledApplication(openEntry, {
  openSettings,
  reportError = message => console.error(message),
} = {}) {
  const directory = applicationDirectory();
  if (!nicotine.packaged && !openSettings) return openEntry(directory);
  const workerArgument = nicotine.args.find(value => value.startsWith('--nicotine-update-worker='));
  const settingsUpdater = nicotine.args.find(value => value.startsWith('--nicotine-settings-updater='));
  const metadata = applicationMetadata();
  const appWorker = nicotine.args.some(value => metadata?.update_worker_arguments?.some(name => value === '--' + name || value.startsWith('--' + name + '=')));
  const automated = appWorker || nicotine.args.some(value => /^--(help|version|self-test|model-test|engine-test|ui-test|render|probe|window-watchdog)(=|$)/.test(value));
  if (settingsUpdater) {
    const { fullApp } = await import('./full-app.js');
    if (!fullApp) throw Error('Runtime replacement requires this platform’s installer.');
    const { UpdateStore } = await import('./store.js');
    fullApp.runFullUpdate(new UpdateStore(metadata), settingsUpdater.slice('--nicotine-settings-updater='.length));
    return;
  }
  if (openSettings && await openSettings()) return;

  // Source development and automated app tests never check or activate updates.
  if (nicotine.packaged && metadata?.identifier && metadata.update_catalog !== false && !automated && !nicotine.directory().development) {
    let recovering = false;
    try {
      if (workerArgument) {
        const { UpdateStore } = await import('./store.js');
        const store = new UpdateStore(metadata);
        const { runWorker } = await import('./worker.js');
        const [mode, token = ''] = workerArgument.slice('--nicotine-update-worker='.length).split(':');
        if (!['check','refresh','download','reinstall'].includes(mode) || token && !/^[0-9a-f-]{36}$/.test(token))
          throw Error('Invalid update worker request');
        await runWorker(store, mode === 'download' || mode === 'reinstall', mode !== 'check', mode === 'reinstall', token);
        return;
      }
      const { UpdateFiles } = await import('./files.js');
      const store = new UpdateFiles(metadata);
      const journal = nicotine.platform === 'linux' && store.read('in-place-journal');
      if (journal) {
        recovering = true;
        const { fullApp } = await import('./full-app.js');
        const restored = fullApp.recoverInPlace(store, journal);
        recovering = false;
        if (restored) {
          fullApp.spawnFullApp([nicotine.executable, ...nicotine.args], store.storage);
          return;
        }
      }
      const token = store.storage.environment('NICOTINE_FULL_UPDATE');
      if (/^[0-9a-f-]{36}$/.test(token || '') && (await import('./full-app.js')).fullApp) {
        const request = store.read('full-request-' + token);
        if (request?.release?.runtimeVersion === runtimeVersion &&
            compareVersions(metadata.version, request.release.version) === 0) {
          updateLaunch.success = () => {
            store.write('full-status-' + token, {status:'success'});
            store.storage.setEnvironment('NICOTINE_FULL_UPDATE', null);
            return true;
          };
        }
      }
    } catch (error) {
      if (workerArgument) throw Error('App update: ' + error.message);
      try { reportError('App update: ' + error.message); }
      catch { /* The diagnostic stream may be closed. */ }
      if (recovering) throw Error('Cannot recover interrupted app update: ' + error.message);
      // A failing update service must not prevent the installed app from opening.
    }
  }
  if (workerArgument) throw Error('App update: Update worker is unavailable for this invocation');
  return openEntry(directory);
}
