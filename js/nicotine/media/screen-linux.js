import { Portal } from './portal-gtk.js';
import { base64 } from '../../base64.js';
import { ScreenPointer } from './screen-pointer-linux.js';
export class LinuxScreen {
  constructor(app) {
    this.app = app;
    this.generation = 0;
    this.active = false;
  }
  start() {
    if (this.active) return;
    this.portal ??= new Portal(this.app);
    this.active = true;
    const generation = ++this.generation;
    const p = this.portal;
    this.cancel = p.gio.ptr.g_cancellable_new();
    const fail = (error) => {
      if (generation !== this.generation) return;
      this.stop();
      this.app.update({ screen: { state: 'error', detail: error.message } });
    };
    this.app.update({
      screen: { state: 'starting', detail: 'Choose a monitor in the desktop sharing dialog.' },
    });
    const created = p.callback((_source, result) => {
      const error = new BigUint64Array(1),
        session = p.api.ptr.xdp_portal_create_screencast_session_finish(
          p.handle,
          result,
          error.buffer,
        );
      p.check(session, error);
      if (generation !== this.generation) {
        p.api.void.xdp_session_close(session);
        p.object.void.g_object_unref(session);
        return;
      }
      this.session = session;
      const started = p.callback((_source, result) => {
        const error = new BigUint64Array(1);
        p.check(p.api.xdp_session_start_finish(session, result, error.buffer), error);
        if (generation !== this.generation) return;
        const streams = p.api.ptr.xdp_session_get_streams(session);
        if (!p.glib.u64.g_variant_n_children(streams))
          throw Error('The portal returned no monitor stream');
        const first = p.glib.ptr.g_variant_get_child_value(streams, 0n),
          nodeValue = p.glib.ptr.g_variant_get_child_value(first, 0n),
          properties = p.glib.ptr.g_variant_get_child_value(first, 1n);
        const node = p.glib.u32.g_variant_get_uint32(nodeValue);
        let width = 1280,
          height = 720,
          x = 0,
          y = 0;
        for (const name of ['size', 'position']) {
          const pair = p.glib.ptr.g_variant_lookup_value(properties, name, null);
          if (Native.isNull(pair)) continue;
          const values = [];
          for (let i = 0; i < 2; i++) {
            const child = p.glib.ptr.g_variant_get_child_value(pair, BigInt(i));
            values.push(p.glib.g_variant_get_int32(child));
            p.glib.void.g_variant_unref(child);
          }
          if (name === 'size') [width, height] = values;
          else [x, y] = values;
          p.glib.void.g_variant_unref(pair);
        }
        for (const value of [properties, nodeValue, first]) p.glib.void.g_variant_unref(value);
        if (width <= 0 || height <= 0) throw Error('Invalid monitor size');
        this.fd = p.api.xdp_session_open_pipewire_remote(session);
        if (this.fd < 0) throw Error('Cannot open the PipeWire screen stream');
        this.gst = Native.library('libgstreamer-1.0.so.0');
        this.sinkApi = Native.library('libgstapp-1.0.so.0');
        this.gst.void.gst_init(null, null);
        const previewHeight = Math.max(2, Math.round((640 * height) / width));
        // Keep cursor metadata on a separate raw branch: converters and JPEG
        // encoders need not preserve it. Both sinks are polled on the UI thread.
        const pipeline = `pipewiresrc fd=${this.fd} path=${node} do-timestamp=true ! tee name=desktop
          desktop. ! queue leaky=downstream max-size-buffers=1 ! appsink name=cursor max-buffers=1 drop=true sync=false
          desktop. ! queue leaky=downstream max-size-buffers=1 ! videoconvert ! videoscale ! videorate drop-only=true ! video/x-raw,width=640,height=${previewHeight},framerate=8/1 ! jpegenc quality=72 ! appsink name=preview max-buffers=1 drop=true sync=false`;
        const pipelineError = new BigUint64Array(1);
        this.pipeline = this.gst.ptr.gst_parse_launch(pipeline, pipelineError.buffer);
        p.check(this.pipeline, pipelineError);
        this.bus = this.gst.ptr.gst_element_get_bus(this.pipeline);
        this.sink = this.gst.ptr.gst_bin_get_by_name(this.pipeline, 'preview');
        this.cursorSink = this.gst.ptr.gst_bin_get_by_name(this.pipeline, 'cursor');
        this.pointer = new ScreenPointer(this.app, this.gst);
        if (Native.isNull(this.sink)) throw Error('Cannot create preview sink');
        if (this.gst.gst_element_set_state(this.pipeline, 4) === 0)
          throw Error('Cannot start the desktop preview');
        this.app.update({
          geometry: { x, y, width, height },
          screen: {
            state: 'active',
            detail: 'Portal-authorized live desktop preview. Nothing is transmitted.',
          },
        });
      }, fail);
      p.api.void.xdp_session_start(session, p.parent, this.cancel, started, null);
    }, fail);
    p.api.void.xdp_portal_create_screencast_session(
      p.handle,
      1,
      0,
      4, // Cursor metadata, for a separate cursor overlay.
      0,
      null,
      this.cancel,
      created,
      null,
    );
  }
  poll() {
    if (!this.pipeline || !this.active) return;
    try {
      const message = this.gst.ptr.gst_bus_pop_filtered(this.bus, 2);
      if (!Native.isNull(message)) {
        const error = new BigUint64Array(1),
          debug = new BigUint64Array(1);
        this.gst.void.gst_message_parse_error(message, error.buffer, debug.buffer);
        this.gst.void.gst_message_unref(message);
        const problem = this.portal.error(error);
        if (debug[0]) this.portal.glib.void.g_free(Native.pointer(debug[0]));
        throw problem || Error('Desktop stream failed');
      }
      if (this.cursorSink) {
        const cursorSample = this.sinkApi.ptr.gst_app_sink_try_pull_sample(this.cursorSink, 0n);
        if (!Native.isNull(cursorSample)) {
          try { this.pointer.read(cursorSample); }
          finally { this.gst.void.gst_sample_unref(cursorSample); }
        }
      }
      const sample = this.sinkApi.ptr.gst_app_sink_try_pull_sample(this.sink, 0n);
      if (Native.isNull(sample)) return;
      try {
        const buffer = this.gst.ptr.gst_sample_get_buffer(sample),
          length = Number(this.gst.u64.gst_buffer_get_size(buffer));
        if (length > 2097152) throw Error('Unexpectedly large screen frame');
        const bytes = new ArrayBuffer(length);
        if (Number(this.gst.u64.gst_buffer_extract(buffer, 0n, bytes, BigInt(length))) !== length)
          throw Error('Cannot copy preview frame');
        this.app.update({ frame: 'data:image/jpeg;base64,' + base64(bytes), embeddedCursor: false });
      } finally {
        this.gst.void.gst_sample_unref(sample);
      }
    } catch (error) {
      this.stop();
      this.app.update({ screen: { state: 'error', detail: error.message } });
    }
  }
  stop() {
    this.generation++;
    this.active = false;
    const p = this.portal;
    if (!p) return;
    if (this.cancel) {
      p.gio.void.g_cancellable_cancel(this.cancel);
      p.object.void.g_object_unref(this.cancel);
      this.cancel = null;
    }
    if (this.pipeline) {
      this.gst.gst_element_set_state(this.pipeline, 1);
      if (this.bus) this.gst.void.gst_object_unref(this.bus);
      this.bus = null;
      if (this.sink) this.gst.void.gst_object_unref(this.sink);
      if (this.cursorSink) this.gst.void.gst_object_unref(this.cursorSink);
      this.cursorSink = null;
      this.gst.void.gst_object_unref(this.pipeline);
      this.pipeline = null;
      this.sink = null;
    }
    if (this.fd !== undefined && this.fd >= 0) {
      this.app.libc.close(this.fd);
      this.fd = -1;
    }
    if (this.session) {
      p.api.void.xdp_session_close(this.session);
      p.object.void.g_object_unref(this.session);
      this.session = null;
    }
    this.app.update({ screenPointer: null, screen: { state: 'stopped', detail: 'Preview is off.' } });
  }
  close() {
    this.stop(); /* Keep portal/callback owners alive until the native loop exits. */
  }
}
