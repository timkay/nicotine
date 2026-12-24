// Theme files are data, never executable style sheets or scripts.
export const roles = ['background', 'surface', 'text', 'muted', 'accent', 'border'];
export const palettes = {
  light: {background: '#f3f4f8', surface: '#ffffff', text: '#202436', muted: '#596176', accent: '#6549bd', border: '#b8bfce'},
  dark: {background: '#141827', surface: '#242a40', text: '#edf0fa', muted: '#adb7cf', accent: '#aa94f0', border: '#616d89'},
};
export const defaultTheme = {version: 1, mode: 'system', name: 'Custom', colors: {...palettes.dark}};
export function validateTheme(value) {
  if (!value || value.version !== 1 || !['system', 'light', 'dark', 'custom'].includes(value.mode)) throw Error('Expected a version-1 theme with System, Light, Dark or Custom mode.');
  if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 80) throw Error('Theme name must contain 1–80 characters.');
  const colors = {};
  for (const role of roles) {
    if (typeof value.colors?.[role] !== 'string' || !/^#[0-9a-f]{6}$/i.test(value.colors[role])) throw Error('Invalid ' + role + ' color; use #RRGGBB.');
    colors[role] = value.colors[role].toLowerCase();
  }
  const result = {version: 1, mode: value.mode, name: value.name.trim(), colors};
  if (value.defaults !== undefined) result.defaults = validateTheme({...result, colors: value.defaults}).colors;
  return result;
}
export function themeColors(theme, dark = true) {
  return theme.mode === 'custom' ? theme.colors : palettes[theme.mode === 'system' ? dark ? 'dark' : 'light' : theme.mode];
}
export function contrast(first, second) {
  function luminance(hex) {
    const rgb = [1, 3, 5].map(start => parseInt(hex.slice(start, start + 2), 16) / 255);
    const linear = rgb.map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
  }
  const a = luminance(first), b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

export function validateLibrary(value) {
  if (!value || value.version !== 1 || !Array.isArray(value.themes) || value.themes.length > 100) throw Error('Invalid theme library.');
  const names = new Set();
  const themes = value.themes.map(theme => {
    const result = validateTheme(theme);
    if (result.mode !== 'custom' || names.has(result.name)) throw Error('Saved themes require unique names.');
    names.add(result.name); return result;
  });
  return {version: 1, themes};
}
