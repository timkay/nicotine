// Loaded with model.js as one inline module, in local application pages only.
// Pointer selection stays compact; keyboard navigation keeps a visible indicator.
document.documentElement.dataset.nicotineInput = 'pointer';
document.addEventListener('pointerdown', () => { document.documentElement.dataset.nicotineInput = 'pointer'; }, true);
document.addEventListener('keydown', event => {
  if (event.key === 'Tab')
    document.documentElement.dataset.nicotineInput = 'keyboard';
}, true);
const systemAppearance = matchMedia('(prefers-color-scheme: dark)');
let selection;
window.nicotineThemeError = message => window.alert(message);
window.nicotineApplyTheme = value => {
  const next = validateTheme(value);
  if (JSON.stringify(next) === JSON.stringify(selection)) return;
  selection = next;
  applyPalette();
  window.dispatchEvent(new CustomEvent('nicotine-theme', {detail: next}));
};
function applyPalette() {
  if (!selection) return;
  const colors = themeColors(selection, systemAppearance.matches);
  const root = document.documentElement;
  for (const role of roles) root.style.setProperty('--theme-' + role, colors[role]);
  root.dataset.nicotineTheme = selection.mode;
  root.style.colorScheme = selection.mode === 'system' ? systemAppearance.matches ? 'dark' : 'light'
    : selection.mode === 'custom' ? contrast(colors.text, '#ffffff') > contrast(colors.text, '#000000') ? 'light' : 'dark' : selection.mode;
}
systemAppearance.addEventListener('change', applyPalette);
