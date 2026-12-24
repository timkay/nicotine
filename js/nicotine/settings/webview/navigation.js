export function settingsSection(args) {
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    const value = argument === '--section' ? args[++index]
      : argument.startsWith('--section=') ? argument.slice(10)
      : argument.match(/^nicotine:\/\/settings\/(overview|app|themes|updates|closing|debugging|report)\/?$/)?.[1];
    if (['overview', 'app', 'themes', 'updates', 'closing', 'debugging', 'report'].includes(value)) return value;
  }
  return 'overview';
}
