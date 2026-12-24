import { NativeSettingsModel } from './native-model.js';
import { run } from './native-adapter.js';

export function runNativeSettings(section = 'overview', owner = null) {
  return run(new NativeSettingsModel(section, owner));
}
