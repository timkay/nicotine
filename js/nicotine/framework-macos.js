// Native.library resolves lazily. Objective-C-only callers need the framework
// loaded before looking up its classes. The registry is shared by all windows.
export function loadMacFramework(name, className) {
  const objc = Native.library('/usr/lib/libobjc.A.dylib');
  if (!Native.isNull(objc.ptr.objc_getClass(className))) return;
  const system = Native.library('/usr/lib/libSystem.B.dylib');
  const path = `/System/Library/Frameworks/${name}.framework/${name}`;
  if (Native.isNull(system.ptr.dlopen(path, 2))) throw Error('Cannot load ' + name);
}
