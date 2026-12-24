// An adapter organizes native calls; it does not declare native bindings.
export class Adapter {}

// Probe an optional Linux symbol without calling it with invented arguments.
export function hasNativeSymbol(path, name) {
  const loader = Native.search(['libdl.so.2', 'libc.so.6']);
  const handle = loader.ptr.dlopen(path, 1); // RTLD_LAZY
  if (Native.isNull(handle)) return false;
  try { return !Native.isNull(loader.ptr.dlsym(handle, name)); }
  finally { loader.dlclose(handle); }
}
