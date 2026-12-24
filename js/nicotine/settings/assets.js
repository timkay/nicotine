import { File } from '../file.js';

export function settingsAsset(name) {
  return File.fromModule(import.meta, name);
}
