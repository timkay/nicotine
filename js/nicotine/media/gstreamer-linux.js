// Enumerate only installed video decoder factories for the requested codec.
// The caller chooses the stream caps and whether partial support is sufficient.
export function videoDecoders(codec, stream, {minimumRank = 0, requireAll = true} = {}) {
  const gst = Native.library('libgstreamer-1.0.so.0');
  const libc = Native.library('libc.so.6'), glib = Native.library('libglib-2.0.so.0');
  if (!gst.gst_init_check(null, null, null)) return [];
  const generic = gst.ptr.gst_caps_from_string(codec);
  const caps = gst.ptr.gst_caps_from_string(stream);
  const result = [];
  let factories;
  try {
    if (Native.isNull(generic) || Native.isNull(caps)) throw Error('Invalid GStreamer decoder caps');
    // GstElementFactoryListType is uint64: decoder bit 0, video bit 49.
    factories = gst.ptr.gst_element_factory_list_get_elements(1n | (1n << 49n), minimumRank);
    let current = factories;
    while (!Native.isNull(current)) {
      // GList on supported 64-bit Linux ABIs: data, next, previous pointers.
      const links = new BigUint64Array(3);
      libc.ptr.memcpy(links.buffer, current, 24n);
      const factory = Native.pointer(links[0]);
      current = Native.pointer(links[1]);
      if (!gst.gst_element_factory_can_sink_any_caps(factory, generic)) continue;
      const allocated = gst.ptr.gst_object_get_name(factory);
      let name;
      try { name = libc.str.strncpy(new ArrayBuffer(256), allocated, 255n); }
      finally { glib.void.g_free(allocated); }
      if (!/^[a-zA-Z0-9_-]+$/.test(name)) continue;
      const category = gst.str.gst_element_factory_get_metadata(factory, 'klass') || '';
      const compatible = requireAll ? gst.gst_element_factory_can_sink_all_caps(factory, caps)
        : gst.gst_element_factory_can_sink_any_caps(factory, caps);
      result.push({name, installed:true, compatible:!!compatible,
        rank:gst.u32.gst_plugin_feature_get_rank(factory), hardware:category.split('/').includes('Hardware')});
    }
  } finally {
    if (factories && !Native.isNull(factories)) gst.void.gst_plugin_feature_list_free(factories);
    if (!Native.isNull(caps)) gst.void.gst_caps_unref(caps);
    if (!Native.isNull(generic)) gst.void.gst_caps_unref(generic);
  }
  return result;
}

// Configure only the named factories in the environment inherited by new
// WebKit children. A caller that serializes launches can restore the old ranks.
export function setDecoderRanks(ranks, {preserveExisting = false} = {}) {
  const libc = Native.library('libc.so.6');
  const previous = libc.str.getenv('GST_PLUGIN_FEATURE_RANK');
  const entries = (previous || '').split(',').filter(Boolean);
  const configured = new Set(entries.map(entry => entry.trim().split(':')[0]));
  const retained = preserveExisting ? entries : entries.filter(entry => !ranks.has(entry.trim().split(':')[0]));
  const added = [];
  for (const [name, rank] of ranks) {
    if (!/^[a-zA-Z0-9_-]+$/.test(name) || !Number.isSafeInteger(rank) || rank < 0) throw Error('Invalid decoder rank');
    if (!preserveExisting || !configured.has(name)) added.push(name + ':' + rank);
  }
  if (!added.length) return {added, restore() {}};
  if (libc.setenv('GST_PLUGIN_FEATURE_RANK', [...retained, ...added].join(','), 1))
    throw Error('Cannot set GStreamer decoder ranks');
  return {added, restore() {
    if (previous == null) libc.unsetenv('GST_PLUGIN_FEATURE_RANK');
    else libc.setenv('GST_PLUGIN_FEATURE_RANK', previous, 1);
  }};
}
