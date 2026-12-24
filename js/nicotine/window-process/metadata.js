// Keep unrelated environment values out of snapshots and logs. Inherited
// metadata alone is insufficient: image/invocation must agree with the handoff.
function sameExecutable(saved, observed) {
  if (typeof saved !== 'string' || !saved || typeof observed !== 'string') return false;
  if (saved === observed) return true;
  if (nicotine.platform === 'windows') return saved.replaceAll('\\', '/') === observed.replaceAll('\\', '/');
  // Linux appends this marker to /proc/PID/exe after an in-place replacement.
  return nicotine.platform === 'linux' && observed === saved + ' (deleted)';
}

export function launchMetadata(environment, executable, args) {
  if (!Array.isArray(args) || !args.length || args.some(arg =>
    /^-[^-]*f/.test(arg) || /^--(fg|help|self-test|model-test|engine-test|ui-test|render|probe|buddy-test|chat-test|dialog-test|live-test-credentials|window-watchdog|resolve-host|rdp-worker)(=|$)/.test(arg))) return null;
  const value = environment.find(value => value.startsWith('NICOTINE_APP='));
  if (!value) return null;
  try {
    const metadata = JSON.parse(value.slice(value.indexOf('=') + 1));
    if (metadata.backgrounded !== true || !sameExecutable(metadata.executable, executable) ||
        typeof metadata.path !== 'string' || !metadata.path || metadata.path.includes('\0')) return null;
    if (!Array.isArray(metadata.arguments) || metadata.arguments.length !== args.length ||
        args.some((arg, index) => arg !== metadata.arguments[index])) return null;
    // A separate app-data directory is a separate instance universe. Derive
    // scope from the process's original environment, not inherited handoff data.
    const setting = name => {
      const prefix = name + '=';
      const entry = environment.find(value => nicotine.platform === 'windows'
        ? value.toUpperCase().startsWith(prefix) : value.startsWith(prefix));
      return entry ? entry.slice(prefix.length) : '';
    };
    const home = setting('HOME');
    let directory;
    if (nicotine.platform === 'windows') directory = setting('LOCALAPPDATA');
    else if (nicotine.platform === 'macos') directory = home && home + '/Library/Application Support';
    else directory = setting('XDG_DATA_HOME') || (home && home + '/.local/share');
    if (!directory) return null;
    return {...metadata, dataDirectory:directory + (nicotine.platform === 'linux' ? '/nicotine' : '/Nicotine')};
  } catch (_) { return null; }
}
