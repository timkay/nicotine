// Keep the presentation lazy while declaring its bundle-owned source/assets.
export async function openLogWindow(parent, generation) {
  const module = await import('./owned.js');
  if (generation !== parent.childWindowGeneration) return null;
  return module.openLogWindow(parent, generation);
}
