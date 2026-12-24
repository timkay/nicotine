// The authenticated file table is immutable for the life of this bundle.
const indexes = new WeakMap();

export function bundleDirectories(entries) {
  let directories = indexes.get(entries);
  if (directories) return directories;
  directories = new Map([['', new Set()]]);
  for (let name of Object.keys(entries)) {
    for (;;) {
      const slash = name.lastIndexOf('/');
      const parent = slash < 0 ? '' : name.slice(0, slash);
      const child = name.slice(slash + 1);
      const siblings = directories.get(parent);
      if (siblings) {
        siblings.add(child);
        break;
      }
      directories.set(parent, new Set([child]));
      name = parent;
    }
  }
  indexes.set(entries, directories);
  return directories;
}
