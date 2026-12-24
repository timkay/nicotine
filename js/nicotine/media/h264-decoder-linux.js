// Installed FFmpeg GStreamer decoder. The caller supplies H.264 access units
// and can request a vertical range of decoded I420 rows for partial updates.
export class H264Decoder {
  constructor() {
    this.gst = Native.library('libgstreamer-1.0.so.0');
    this.app = Native.library('libgstapp-1.0.so.0');
    this.video = Native.library('libgstvideo-1.0.so.0');
    this.libc = Native.library('libc.so.6');
    this.glib = Native.library('libglib-2.0.so.0');
    this.pending = new Map();
    this.sequence = 0;
    if (!this.gst.gst_init_check(null, null, null)) throw Error('Cannot initialize GStreamer');
    const error = new BigUint64Array(1);
    this.pipeline = this.gst.ptr.gst_parse_launch(
      'appsrc name=input format=time is-live=true block=false caps="video/x-h264,stream-format=byte-stream,alignment=au" ! ' +
      'avdec_h264 max-threads=1 direct-rendering=false output-corrupt=false ! ' +
      'video/x-raw,format=I420 ! appsink name=output sync=false async=false max-buffers=16 drop=false', error.buffer);
    if (error[0] || Native.isNull(this.pipeline)) {
      if (error[0]) this.glib.void.g_error_free(Native.pointer(error[0]));
      this.close(); throw Error('Cannot create the installed FFmpeg H.264 decoder');
    }
    this.input = this.gst.ptr.gst_bin_get_by_name(this.pipeline, 'input');
    this.output = this.gst.ptr.gst_bin_get_by_name(this.pipeline, 'output');
    this.bus = this.gst.ptr.gst_element_get_bus(this.pipeline);
    if (this.gst.gst_element_set_state(this.pipeline, 4) === 0) {
      this.close(); throw Error('Cannot start FFmpeg H.264 decoding');
    }
  }
  at(pointer, offset) { return Native.pointer(Native.address(pointer) + BigInt(offset)); }
  prepare(bytes) { return bytes; }
  pictureRows(context, height) { return {top:0, bottom:height}; }
  submit(bytes, context) {
    if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > 8 * 1024 * 1024)
      throw Error('Invalid H.264 access unit');
    if (this.pending.size >= 16) throw Error('FFmpeg H.264 queue exceeds 16 pictures');
    bytes = this.prepare(bytes);
    if (bytes.byteOffset || bytes.byteLength !== bytes.buffer.byteLength) bytes = bytes.slice();
    const buffer = this.gst.ptr.gst_buffer_new_allocate(null, BigInt(bytes.length), null);
    if (Native.isNull(buffer)) throw Error('Cannot allocate H.264 input');
    const sequence = ++this.sequence;
    // GstBuffer's public LP64 ABI: GstMiniObject (64), pool pointer (8),
    // then the PTS and DTS uint64 fields. Timestamps identify reordered output.
    const timestamp = BigInt(sequence) * 1000000n;
    this.libc.ptr.memcpy(this.at(buffer,72), new BigUint64Array([timestamp,timestamp]).buffer, 16n);
    if (Number(this.gst.u64.gst_buffer_fill(buffer, 0n, bytes.buffer, BigInt(bytes.length))) !== bytes.length) {
      this.gst.void.gst_buffer_unref(buffer); throw Error('Cannot copy H.264 input');
    }
    this.pending.set(sequence, {context, started:Date.now()});
    // push_buffer takes ownership even on failure; never unref it twice.
    if (this.app.gst_app_src_push_buffer(this.input, buffer) !== 0) {
      this.pending.delete(sequence); throw Error('FFmpeg rejected H.264 input');
    }
  }
  poll() {
    const error = this.gst.ptr.gst_bus_pop_filtered(this.bus, 2);
    if (!Native.isNull(error)) {
      this.gst.void.gst_message_unref(error); throw Error('FFmpeg H.264 decoding failed');
    }
    const sample = this.app.ptr.gst_app_sink_try_pull_sample(this.output, 0n);
    if (Native.isNull(sample)) return null;
    let info;
    try {
      const buffer = this.gst.ptr.gst_sample_get_buffer(sample);
      const timestamp = new BigUint64Array(1);
      this.libc.ptr.memcpy(timestamp.buffer, this.at(buffer,72), 8n);
      const sequence = Number(timestamp[0] / 1000000n), pending = this.pending.get(sequence);
      if (!pending) throw Error('Unexpected FFmpeg H.264 output timestamp');
      this.pending.delete(sequence);
      const caps = this.gst.ptr.gst_sample_get_caps(sample);
      info = this.video.ptr.gst_video_info_new_from_caps(caps);
      if (Native.isNull(info)) throw Error('Invalid FFmpeg output format');
      // GstVideoInfo and GstVideoMeta are public GStreamer 1.x LP64 layouts.
      const fields = new ArrayBuffer(120);
      this.libc.ptr.memcpy(fields, info, 120n);
      const view = new DataView(fields), width = view.getInt32(16,true), height = view.getInt32(20,true);
      if (width < 1 || height < 1 || width > 4096 || height > 4096) throw Error('Invalid FFmpeg output dimensions');
      const layout = Array.from({length:3}, (_,index) => ({
        offset:Number(view.getBigUint64(72 + index * 8,true)), stride:view.getInt32(104 + index * 4,true)}));
      const meta = this.video.ptr.gst_buffer_get_video_meta(buffer);
      if (!Native.isNull(meta)) {
        const metadata = new ArrayBuffer(96); this.libc.ptr.memcpy(metadata, meta, 96n);
        const v = new DataView(metadata);
        if (v.getUint32(36,true) !== width || v.getUint32(40,true) !== height || v.getUint32(44,true) !== 3)
          throw Error('Unexpected FFmpeg video metadata');
        for (let index = 0; index < 3; index++) {
          layout[index].offset = Number(v.getBigUint64(48 + index * 8,true));
          layout[index].stride = v.getInt32(80 + index * 4,true);
        }
      }
      const length = Number(this.gst.u64.gst_buffer_get_size(buffer));
      if (length > 32 * 1024 * 1024) throw Error('FFmpeg output exceeds limit');
      for (let index = 0; index < 3; index++) {
        const columns = index ? Math.ceil(width / 2) : width, rows = index ? Math.ceil(height / 2) : height;
        const {offset,stride} = layout[index];
        if (stride < columns || offset < 0 || offset + (rows - 1) * stride + columns > length)
          throw Error('Invalid FFmpeg plane bounds');
      }
      const {top, bottom} = this.pictureRows(pending.context, height);
      if (bottom === 0 && top === 0) return {context:pending.context, latency:Date.now() - pending.started,
        format:'I420',width,height,top:0,rows:0,layout:layout.map(plane => ({offset:0,stride:plane.stride})),data:new Uint8Array(0)};
      if (top < 0 || bottom <= top || bottom > height) throw Error('Invalid decoded picture region');
      const rows = bottom - top;
      const sizes = layout.map((plane,index) => plane.stride * (index ? Math.ceil(rows / 2) : rows));
      const data = new Uint8Array(sizes.reduce((sum,size) => sum + size,0));
      const copiedLayout = [];
      let destination = 0;
      for (let index = 0; index < 3; index++) {
        const source = layout[index].offset + (index ? Math.floor(top / 2) : top) * layout[index].stride;
        // The last allocation row need not include its unused trailing padding.
        const count = Math.min(sizes[index],length - source);
        const target = this.at(data.buffer,destination);
        if (Number(this.gst.u64.gst_buffer_extract(buffer,BigInt(source),target,BigInt(count))) !== count)
          throw Error('Cannot copy FFmpeg output');
        copiedLayout.push({offset:destination,stride:layout[index].stride}); destination += sizes[index];
      }
      return {context:pending.context, latency:Date.now() - pending.started,
        format:'I420', width, height, top, rows, layout:copiedLayout, data};
    } finally {
      if (info && !Native.isNull(info)) this.video.void.gst_video_info_free(info);
      this.gst.void.gst_sample_unref(sample);
    }
  }
  close() {
    if (this.pipeline && !Native.isNull(this.pipeline)) this.gst.gst_element_set_state(this.pipeline,1);
    for (const name of ['input','output','bus','pipeline']) {
      if (this[name] && !Native.isNull(this[name])) this.gst.void.gst_object_unref(this[name]);
      this[name] = null;
    }
    this.pending.clear();
  }
}
