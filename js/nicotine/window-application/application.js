import { installApplicationLog } from '../application-log.js';
import { Application } from '../application.js';

// A window-capable application may still handle a foreground console action.
export class WindowApplication extends Application {
  constructor(options) {
    super(options);
    this.interface = 'gui';
  }

  installApplicationLog() { installApplicationLog(this); }
}
