import { copy, boundedText } from '../native-data.js';
export class Portal {
  constructor(app) {
    this.app = app;
    this.libc = app.libc;
    this.api = Native.library('libportal.so.1');
    this.glib = Native.library('libglib-2.0.so.0');
    this.object = Native.library('libgobject-2.0.so.0');
    this.gio = Native.library('libgio-2.0.so.0');
    this.handle = this.api.ptr.xdp_portal_new();
    this.parent = Native.library('libportal-gtk3.so.1').ptr.xdp_parent_new_gtk(app.window);
    this.callbacks = [];
  }
  callback(handler, onError) {
    const callback = Native.callback.void(null, null, null, (source, result, data) => {
      try {
        handler(source, result, data);
      } catch (error) {
        onError(error);
      }
    });
    this.callbacks.push(callback);
    return callback;
  }
  error(error) {
    if (!error[0]) return null;
    const pointer = Native.pointer(error[0]);
    const data = new DataView(copy(this.libc, pointer, 16));
    const message = boundedText(this.libc, Native.pointer(data.getBigUint64(8, true)));
    this.glib.void.g_error_free(pointer);
    return Error(message || 'Desktop portal failed');
  }
  check(value, error) {
    const problem = this.error(error);
    if (problem) throw problem;
    if (
      value === false ||
      value === 0 ||
      value === null ||
      (typeof value === 'object' && Native.isNull(value))
    )
      throw Error('Desktop portal did not return a session');
    return value;
  }
  property(object, name) {
    const value = new Int32Array(1);
    this.object.void.g_object_get(object, name, value.buffer, null);
    return value[0];
  }
  connect(object, name, examples, handler, onError) {
    const callback = Native.callback.void(...examples, (...args) => {
      try {
        handler(...args);
      } catch (error) {
        onError(error);
      }
    });
    this.callbacks.push(callback);
    return this.object.u64.g_signal_connect_data(object, name, callback, null, undefined, 0);
  }
  close() {
    if (this.parent) {
      this.api.void.xdp_parent_free(this.parent);
      this.parent = null;
    }
    if (this.handle) {
      this.object.void.g_object_unref(this.handle);
      this.handle = null;
    }
  }
}
