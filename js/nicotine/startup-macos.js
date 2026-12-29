import { File } from './file.js';
import { Storage } from './storage.js';
import { startupArguments } from './startup-command.js';

export function loginStartup(app, identifier, getArguments = startupArguments, storage = app.storage ?? new Storage()) {
  const home = storage.environment('HOME');
  if (!home) throw Error('Cannot locate the user LaunchAgents directory');
  const path = home + '/Library/LaunchAgents/' + identifier + '.plist';
  const read = () => File.readText(path, 1024 * 1024);
  const xml = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return {
    enabled() {
      const previous = read();
      return !!previous && !/<key>Disabled<\/key>\s*<true\s*\/>/.test(previous);
    },
    set(enabled) {
      if (app.selfTest) return true;
      if (enabled) {
        const args = getArguments().map(value => '<string>' + xml(value) + '</string>').join('');
        const text = '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>' +
          '<key>Label</key><string>' + xml(identifier) + '</string><key>ProgramArguments</key><array>' +
          args + '</array><key>RunAtLoad</key><true/></dict></plist>\n';
        if (read() !== text) storage.writeText(path, text);
      } else if (storage.libc.unlink(path) !== 0 && storage.errno() !== 2) {
        throw Error('Cannot disable Start at login for ' + app.title);
      }
      return true;
    }
  };
}

export function configureStartup(app, id) {
  const storage = new Storage();
  const preferences = storage.environment('HOME') + '/Library/Preferences';
  storage.mkdir(preferences);
  app.adapter.configureStorage?.(app, storage, preferences + '/nicotine');
  const login = loginStartup(app, 'com.timkay.nicotine.' + id, startupArguments, storage);
  app.setStartup = login.set;
  app.state.startup = login.enabled();
  if (app.state.startup) login.set(true);
}

export { startupArguments };
export function windowLogin(app, {getArguments, identifier = app.identifier} = {}) {
  return loginStartup(app, identifier, getArguments);
}
