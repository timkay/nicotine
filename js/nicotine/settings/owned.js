import { SettingsOwner } from './owner.js';

// A pending presenter belongs to this generation of the parent's native window.
export async function openOwnedSettings(parent, section, generation = parent.childWindowGeneration) {
  const current = () => generation === parent.childWindowGeneration &&
    parent.window && !Native.isNull(parent.window);
  if (!current()) return null;
  const { openSettingsChild } = await parent.loadSettingsPresenter();
  if (!current()) return null;
  const handle = await openSettingsChild(parent, section, {id:parent.id, title:parent.title},
    new SettingsOwner(parent));
  if (!handle || !current()) { handle?.close(); return null; }
  parent.settingsWindow = handle;
  return parent.ownWindow(handle);
}
