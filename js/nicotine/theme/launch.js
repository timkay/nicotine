// The theme editor opens the Themes section of Settings.
import { settingsArguments, openSettings } from '../settings/launch.js';
export function themeArguments() { return settingsArguments('themes'); }
export function openThemeEditor() { return openSettings('themes'); }
