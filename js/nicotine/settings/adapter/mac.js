import { MacWebViewAdapter } from '../../webview-macos.js';
export class Adapter extends MacWebViewAdapter {
  profileIdentifier = 'B543BD3A-E393-4383-8D78-8327C1404E6C';
  attachParent(child,parent) {
    const owner = Native.objc(parent.window);
    owner.void['addChildWindow:ordered:'](child.window,1n);
    return () => { if (child.window) owner.void['removeChildWindow:'](child.window); };
  }
}
