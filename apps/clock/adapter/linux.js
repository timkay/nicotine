import { LinuxAdapter } from '../../../js/nicotine/adapter-linux.js';
import { HyprlandBorder } from './hyprland.js';

export class Adapter extends LinuxAdapter {
  preferences = {};
  startupSupported = true;

  runBasic(app) {
    const border = new HyprlandBorder(), draw = app.draw;
    app.draw = (...args) => {
      draw(...args);
      // The first paint may precede mapping; bounded retries wait for our
      // window to become addressable without touching another Clock instance.
      border.update();
    };
    try { return super.runBasic(app); }
    finally { app.draw = draw; border.close(); }
  }
}
