import { menuLabels } from '../menu-model.js';

export function installUpdateMenu(app, cocoa, menu, position) {
  const type = cocoa.subclass('NSObject', 'UpdateMenu', type => {
    cocoa.method(type, 'updateAction:', 'void', [null], 'v@:@', () => {
      if (app.updateMenuItems.length) app.updateAction('updates');
    });
  });
  const target = cocoa.own(type.ptr.new());
  const item = cocoa.own(cocoa.object(cocoa.klass('NSMenuItem').ptr.alloc()).ptr['initWithTitle:action:keyEquivalent:'](
    cocoa.string(menuLabels.updateAvailable), cocoa.selector('updateAction:'), cocoa.string('')));
  item.void['setTarget:'](target.handle);
  menu.void['insertItem:atIndex:'](item.handle, BigInt(position));
  app.refreshUpdateMenu = () => item.void['setHidden:'](Native.u8(app.updateMenuItems.length ? 0 : 1));
  app.refreshUpdateMenu();
}
