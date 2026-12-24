import { copy } from '../native-data.js';

// pipewiresrc exposes SPA cursor metadata as a GstVideoRegionOfInterestMeta
// named "cursor". Read it before scaling/encoding, on the JavaScript owner
// thread. The raw frame itself stays in GStreamer; only coordinates cross over.
export class ScreenPointer {
  constructor(app, gst) {
    this.app = app;
    this.gst = gst;
    this.video = Native.library('libgstvideo-1.0.so.0');
    this.apiType = this.video.u64.gst_video_region_of_interest_meta_api_get_type();
    this.cursorType = Native.library('libglib-2.0.so.0').u32.g_quark_from_string('cursor');
  }
  read(sample) {
    const buffer = this.gst.ptr.gst_sample_get_buffer(sample);
    const caps = this.gst.ptr.gst_sample_get_caps(sample);
    if (Native.isNull(caps)) return;
    const structure = this.gst.ptr.gst_caps_get_structure(caps, 0);
    const width = new Int32Array(1), height = new Int32Array(1);
    if (!this.gst.gst_structure_get_int(structure, 'width', width.buffer) ||
        !this.gst.gst_structure_get_int(structure, 'height', height.buffer) ||
        width[0] <= 0 || height[0] <= 0) return;
    const state = new BigUint64Array(1);
    for (;;) {
      const meta = this.gst.ptr.gst_buffer_iterate_meta_filtered(buffer, state.buffer, this.apiType);
      if (Native.isNull(meta)) return; // No new cursor metadata: keep the last position.
      // 64-bit GstMeta is 16 bytes; ROI type, ids, x/y follow it.
      const fields = new DataView(copy(this.app.libc, meta, 40));
      if (fields.getUint32(16, true) !== this.cursorType) continue;
      const x = fields.getUint32(28, true) / width[0];
      const y = fields.getUint32(32, true) / height[0];
      this.app.update({screenPointer: {x, y, visible: x >= 0 && x <= 1 && y >= 0 && y <= 1}});
      return;
    }
  }
}
