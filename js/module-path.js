// Preserve the loader's existing identity: a filename for absolute source
// imports, or a relative path for bundled modules and relative source launches.
export function moduleFilename(meta) {
  return meta.filename ?? meta.url.slice('nicotine-bundle:'.length);
}
