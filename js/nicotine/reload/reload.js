import { continueBackground } from '../background/background.js';
import { Adapter } from './adapter.js';
import { ReloadMonitor } from './monitor.js';
import { validateUniversal } from './universal.js';
import { restartArguments } from '../process.js';

export function watchApplication(restart) {
  const adapter = new Adapter();
  const source = adapter.absolute(nicotine.entry);
  const executable = nicotine.executable;
  let args = restartArguments();
  let paths = [source, executable];
  // Loose source apps must restart for imported app and shared-component edits,
  // as well as entry edits. Bundled apps watch their containing payload instead.
  let dependencies;
  if (!nicotine.packaged && /\.(?:m?js)$/.test(source))
    dependencies = nicotine.modules(source, nicotine.platform);
  const executableIdentity = adapter.executableIdentity(executable);
  const executableFingerprint = adapter.fingerprint(executable);
  const separateSource = source !== executable;
  const adjacent = separateSource && nicotine.packaged && nicotine.isInstalledBundle(source);
  let validate = () => {
    if (adapter.executableIdentity(executable) !== executableIdentity)
      throw Error('Replacement runtime architecture does not match the running app');
    // Compile the app graph for every restart. A changed launcher also needs
    // validation, unless its app graph lives in the adjacent companion.
    // The running development launcher can have an unsigned Launch bundle.
    if (!separateSource || (!adjacent && adapter.fingerprint(executable) !== executableFingerprint))
      nicotine.modules(executable, nicotine.platform);
    if (separateSource) nicotine.modules(source, nicotine.platform);
  };
  // A .app contains loose files; its generated index changes for asset-only updates.
  const macBundle = executable.match(/^(.*\.app)\/Contents\/MacOS\//);
  if (macBundle) paths.push(macBundle[1] + '/Contents/Resources/resource.json');
  let launcher, universal = false;
  try { launcher = JSON.parse(adapter.environment('NICOTINE_UNIVERSAL') || 'null'); } catch (_) {}
  // Children of a universal app inherit the environment, but only its own payload
  // belongs to that launcher. A separately launched app must watch itself.
  if (launcher && typeof launcher.app === 'string' && adapter.absolute(launcher.app) === source &&
      typeof launcher.path === 'string' && typeof launcher.python === 'string') {
    universal = true;
    paths = [launcher.path];
    dependencies = undefined;
    args = [launcher.python, launcher.path, '--', ...nicotine.args];
    validate = () => adapter.check([launcher.python, '-c', validateUniversal, launcher.path]);
  }
  const monitor = new ReloadMonitor({paths: [...new Set(paths)], dependencies,
    fingerprint: path => adapter.fingerprint(path), validate, restart,
    report: error => console.error('Automatic restart deferred: ' + error.message)});
  monitor.launch = () => nicotine.backgrounded && !universal
    ? continueBackground(() => adapter.launch(args), args) : adapter.launch(args);
  return monitor;
}
