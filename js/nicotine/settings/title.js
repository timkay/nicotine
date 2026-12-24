// One window name across native and WebView Settings presenters.
export function settingsTitle(owner = null) {
  return owner?.title?.trim() ? owner.title.trim() + ' - Settings' : 'Settings';
}
