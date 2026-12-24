import { nativeArguments } from './process.js';

export function launch(arguments_) {
  const glib = Native.library('libglib-2.0.so.0');
  const storage = nativeArguments(arguments_);
  // GLib reaps this child; a new process does not inherit failed GUI resources.
  if (!glib.g_spawn_async(null, storage.pointers.buffer, null, 4, null, null, null, null)) {
    throw new Error(`Cannot start ${arguments_[0]}`);
  }
}
