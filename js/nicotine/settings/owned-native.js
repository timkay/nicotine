import { NativeSettingsModel } from './native-model.js';
import { run } from './native-adapter.js';

export function openSettingsChild(parent, section, owner, session) {
  const model = new NativeSettingsModel(section, owner, session);
  return run(model, nicotine.platform === 'macos' ? parent.window : parent);
}
