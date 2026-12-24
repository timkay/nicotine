// Apps own their settings definitions, validation, effects, and storage.
// The shared presenters render ordinary rows and return an ID and a value.
export function appSettings(app) {
  return typeof app.appSettings === 'function' ? app.appSettings() : [];
}

export function changeAppSetting(app, id, value) {
  const row = appSettings(app).find(row => row.id === id);
  if (!row || row.enabled === false && !(row.enableWithShift && value === true)) throw Error('This setting is unavailable.');
  if (row.type === 'check' && typeof value !== 'boolean' ||
      row.type === 'choice' && !row.options.some(option => option.value === value && option.enabled !== false) ||
      row.type === 'text' && (typeof value !== 'string' || value.length > (row.maxLength || 4096)) ||
      !['check','choice','text','button'].includes(row.type)) throw Error('Invalid setting value.');
  return app.changeAppSetting(id, value);
}
