import { File } from './file.js';
import { Storage } from './storage.js';
import { startupArguments } from './startup-command.js';

import { desktopCommand, desktopGroup, desktopString } from './desktop-entry.js';

// Both basic windows and list windows keep one registration per app identity.
export function loginStartup(app, id, title, getArguments = startupArguments) {
  const storage = app.storage ?? new Storage();
  const config = storage.environment('XDG_CONFIG_HOME') || `${storage.environment('HOME')}/.config`;
  const path = `${config}/autostart/nicotine-${id}.desktop`;
  const read = () => File.readText(path, 1024 * 1024);
  return {
    enabled() {
      const group = desktopGroup(read());
      return !!group && group.get('Hidden') !== 'true' && group.get('X-GNOME-Autostart-enabled') !== 'false';
    },
    set(enabled) {
      if (app.selfTest) return true;
      if (enabled) {
        const previous = read();
        const group = desktopGroup(previous || '[Desktop Entry]\n');
        if (!group) throw Error('Invalid login startup entry');
        const text = group.update({Type: 'Application', Name: title.replace(/[\r\n]/g, ' '),
          Exec: desktopString(desktopCommand(getArguments())), Terminal: 'false', Hidden: 'false',
          'X-GNOME-Autostart-enabled': 'true'});
        if (text !== previous) storage.writeText(path, text);
      } else if (storage.libc.unlink(path) !== 0 && storage.errno() !== 2) {
        throw Error(`Cannot disable ${title} at login`);
      }
      return true;
    }
  };
}

export function configureStartup(app, id, title) {
  if (app.adapter.configureStorage) {
    const storage = app.storage ?? new Storage();
    const config = storage.environment('XDG_CONFIG_HOME') || storage.environment('HOME') + '/.config';
    app.adapter.configureStorage(app, storage, config + '/nicotine');
  }
  const startup = loginStartup(app, id, title);
  app.setStartup = startup.set;
  app.state.startup = startup.enabled();
  if (app.state.startup) startup.set(true);
}

export { startupArguments };
export function windowLogin(app, {getArguments} = {}) {
  return loginStartup(app, app.id, app.title, getArguments);
}
