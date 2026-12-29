import { launch } from '../process-linux.js';

export function openBrowser(url) { return launch(['xdg-open', url]); }
export function launchSettings(args) { launch(args); }
