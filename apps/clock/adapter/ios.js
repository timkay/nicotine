import { IOSBasicAdapter } from '../../../js/nicotine/ios/basic.js';

export class Adapter extends IOSBasicAdapter {
  accessibilityValue(app) {
    return !app.state.running ? 'Stopwatch stopped' : app.state.split ? 'Split ' + app.state.split : 'Stopwatch running';
  }

  accessibilityActions(app) {
    return [
      {label: 'Start or split stopwatch', run: () => app.startOrSplit()},
      {label: 'Reset stopwatch', run: () => app.reset()},
      {label: 'Settings', run: () => app.openSettings()},
      {label: 'About Clock', run: () => { app.state.overlay = 'about'; }},
      {label: 'Quit', run: () => app.quit()},
    ];
  }
}
