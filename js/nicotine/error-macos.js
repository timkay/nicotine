import {loadMacFramework} from './framework-macos.js';
import { restartArguments } from './process.js';

const dialogs = new Map();
let controllerType;

function errorController(objc) {
  if (controllerType) return controllerType;
  const type = objc.ptr.objc_allocateClassPair(objc.ptr.objc_getClass('NSObject'), 'NicotineErrorController', 0n);
  if (Native.isNull(type)) throw Error('Cannot create Mac error controller');
  function method(name, handler) {
    const callback = Native.callback.void(null, null, null, handler);
    if (!objc.u8.class_addMethod(type, objc.ptr.sel_registerName(name), callback, 'v@:@'))
      throw Error('Cannot install Mac error controller method ' + name);
  }
  try {
    method('windowWillClose:', self => dialogs.get(Native.address(self))?.application.void.stopModal());
    method('performErrorAction:', (self, _selector, sender) => dialogs.get(Native.address(self))?.performAction(sender));
  } catch (error) {
    objc.void.objc_disposeClassPair(type);
    throw error;
  }
  objc.void.objc_registerClassPair(type);
  controllerType = Native.objc(type);
  return controllerType;
}

export function showError({title, message, command = ''}) {
  loadMacFramework('AppKit', 'NSApplication');
  const objc = Native.library('/usr/lib/libobjc.A.dylib');
  const cls = name => Native.objc(objc.ptr.objc_getClass(name));
  const text = value => cls('NSString').ptr['stringWithUTF8String:'](value);
  const rect = (x, y, width, height) => Native.struct([['f64', 'f64'], ['f64', 'f64']], new Float64Array([x, y, width, height]).buffer);
  const application = Native.objc(cls('NSApplication').ptr.sharedApplication());
  application.void['setActivationPolicy:'](0n);
  const window = Native.objc(Native.objc(cls('NSWindow').ptr.alloc()).ptr['initWithContentRect:styleMask:backing:defer:'](rect(0, 0, 620, 220), 15n, 2n, false));
  window.void['setTitle:'](text(title)); window.void['setReleasedWhenClosed:'](false);
  const content = Native.objc(window.ptr.contentView());
  const scroll = Native.objc(Native.objc(cls('NSScrollView').ptr.alloc()).ptr['initWithFrame:'](rect(16, 54, 588, 150)));
  scroll.void['setHasVerticalScroller:'](true); scroll.void['setAutoresizingMask:'](18n);
  const editor = Native.objc(Native.objc(cls('NSTextView').ptr.alloc()).ptr['initWithFrame:'](rect(0, 0, 570, 150)));
  editor.void['setEditable:'](false); editor.void['setSelectable:'](true); editor.void['setString:'](text(message));
  editor.void['setVerticallyResizable:'](true); editor.void['setAutoresizingMask:'](2n);
  Native.objc(editor.ptr.textContainer()).void['setWidthTracksTextView:'](true);
  scroll.void['setDocumentView:'](editor.ptr.self()); content.void['addSubview:'](scroll.ptr.self());
  function performAction(sender) {
    try {
      const action = Number(Native.objc(sender).i64.tag());
      if (action === 1) {
        const pasteboard = Native.objc(cls('NSPasteboard').ptr.generalPasteboard());
        pasteboard.i64.clearContents(); pasteboard.u8['setString:forType:'](text(command || message), text('public.utf8-plain-text'));
      }
      if (action === 2) {
        const [program, ...args] = restartArguments();
        const array = Native.objc(cls('NSMutableArray').ptr.new());
        for (const arg of args) array.void['addObject:'](text(arg));
        const task = Native.objc(cls('NSTask').ptr.new());
        task.void['setLaunchPath:'](text(program)); task.void['setArguments:'](array.ptr.self());
        const started = task.u8['launchAndReturnError:'](null);
        task.void.release(); array.void.release();
        if (!started) throw new Error('Cannot restart app');
        window.void.close();
      }
      if (action === 3) window.void.close();
    } catch (error) { editor.void['setString:'](text(message + '\n\n' + error.message)); }
  }
  const controller = Native.objc(errorController(objc).ptr.new());
  const identity = Native.address(controller.ptr.self());
  dialogs.set(identity, {performAction, application});
  window.void['setDelegate:'](controller.ptr.self());
  for (const [index, label] of [command ? 'Copy command' : 'Copy error', 'Restart', 'Close'].entries()) {
    const button = Native.objc(Native.objc(cls('NSButton').ptr.alloc()).ptr['initWithFrame:'](rect(292 + index * 102, 12, 96, 30)));
    button.void['setTitle:'](text(label)); button.void['setBezelStyle:'](1n);
    button.void['setTag:'](BigInt(index + 1)); button.void['setTarget:'](controller.ptr.self());
    button.void['setAction:'](objc.ptr.sel_registerName('performErrorAction:'));
    button.void['setAutoresizingMask:'](1n); content.void['addSubview:'](button.ptr.self());
    button.void.release();
  }
  window.void['setLevel:'](8n); // NSModalPanelWindowLevel
  window.void.center(); window.void['makeKeyAndOrderFront:'](null);
  application.void['activateIgnoringOtherApps:'](true);
  try { application.i64['runModalForWindow:'](window.ptr.self()); }
  finally {
    window.void['setDelegate:'](null);
    dialogs.delete(identity);
    window.void.release();
    controller.void.release();
    editor.void.release();
    scroll.void.release();
  }
}
