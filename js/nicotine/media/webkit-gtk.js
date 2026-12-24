// WebKit caches renderer configuration during process initialization.
export function configureGtkRendering(acceleration, nvidiaBypass) {
  const libc = Native.library('libc.so.6');
  const bypass = acceleration && nvidiaBypass;
  libc.setenv('WEBKIT_DISABLE_COMPOSITING_MODE', acceleration ? '0' : '1', 1);
  // Honor WebKit's driver restrictions unless the user explicitly overrides
  // them. The override needs SHM transport on NVIDIA to avoid unsupported GBM buffers.
  libc.setenv('WEBKIT_FORCE_DMABUF_RENDERER', bypass ? '1' : '0', 1);
  libc.setenv('WEBKIT_DMABUF_RENDERER_FORCE_SHM', bypass ? '1' : '0', 1);
}

export function enableVideoTracks(webkit, web) {
  // Older installed WebKit versions retain the canvas path.
  try {
    const settings = webkit.ptr.webkit_web_view_get_settings(web);
    const features = webkit.ptr.webkit_settings_get_all_features();
    try {
      const length = Number(webkit.u64.webkit_feature_list_get_length(features));
      for (let index = 0; index < length; index++) {
        const feature = webkit.ptr.webkit_feature_list_get(features, index);
        if (webkit.str.webkit_feature_get_identifier(feature) === 'MediaStreamTrackProcessing') {
          webkit.void.webkit_settings_set_feature_enabled(settings, feature, 1);
          return;
        }
      }
    } finally { webkit.void.webkit_feature_list_unref(features); }
  } catch (error) { console.log('GTK video tracks unavailable: ' + error.message); }
}
