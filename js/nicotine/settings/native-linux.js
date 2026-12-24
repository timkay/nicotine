import { run as runGtk } from './native-gtk.js';
import { run as runQt } from './qt/adapter.js';

export function run(model, parent = null) {
  // An owned window shares the existing GTK loop. A standalone companion
  // can launch the separate QML process when explicitly requested.
  if (!parent && nicotine.args.includes('--nicotine-settings-backend=qt')) return runQt(model);
  return runGtk(model, parent);
}
