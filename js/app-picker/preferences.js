// JSON arrays discard named properties when saved.
export function pickerPreferences(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}
