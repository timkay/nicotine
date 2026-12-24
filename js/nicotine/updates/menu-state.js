import { menuLabels } from '../menu-model.js';

// Manual checks live in Settings. The shortcut only announces a newer release.
export function updateMenuItems(state = {}) {
  if (!state.version) return [];
  return [{id:'updates', label:menuLabels.updateAvailable,
    attention:state.ready ? 'ready' : 'available'}];
}
