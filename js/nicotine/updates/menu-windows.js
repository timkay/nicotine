import { wide } from '../text.js';
import { menuLabels } from '../menu-model.js';

export function installUpdateMenu(app, user, menu, position) {
  const id = 0x1a00;
  let present = false;
  const refresh = () => {
    const available = !!app.updateMenuItems.length;
    if (available === present) return;
    if (available) user.InsertMenuW(menu, position, 0x400, BigInt(id), wide(menuLabels.updateAvailable));
    else user.DeleteMenu(menu, id, 0);
    present = available;
  };
  refresh();
  return {refresh, dispatch(command) {
    if (command !== id || !app.updateMenuItems.length) return false;
    app.updateAction('updates');
    return true;
  }};
}
