import { registerAppIcon } from './icon-linux.js';
import { showError } from './error-linux.js';
import { Adapter, hasNativeSymbol } from './adapter.js';
import { createDrawing } from './drawing-cairo.js';
import { configureStartup } from './startup-linux.js';

const libraryName = 'libnicotine-qt.so';
let selectedLibrary;

function qtLibrary() {
  if (selectedLibrary !== undefined) return selectedLibrary;
  const candidates = [libraryName];
  // The optional adapter can also be distributed alongside a relocated executable.
  const executable = nicotine.executable;
  if (executable.startsWith('/')) candidates.push(executable.slice(0, executable.lastIndexOf('/') + 1) + libraryName);
  selectedLibrary = candidates.find(path => hasNativeSymbol(path, 'nicotine_qt_get_topmost')) || null;
  return selectedLibrary;
}

export class QtAdapter extends Adapter {
  static available() { return qtLibrary() !== null; }

  settingsBackend = 'qt';
  showError(error) { showError(error); }

  createDrawing(app) { return createDrawing(app); }

  runBasic(app) {
    const cairo = app.drawing.cairo;
    const library = qtLibrary();
    if (!library) throw Error('The Nicotine Qt adapter is unavailable');
    const qt = Native.library(library);
    app.showThemeDialog = (settings, select, edit) => {
      const changed = Native.callback.void(0, app.guarded(index => select(settings.choices[index].value)));
      const editor = Native.callback.void(app.guarded(edit));
      qt.void.nicotine_qt_show_theme_dialog(settings.choices.map(item => item.label).join('\n'),
        settings.choices.findIndex(item => item.value === settings.choice), changed, editor);
    };
    configureStartup(app, app.id, app.title);
    const hasAppId = hasNativeSymbol(library, 'nicotine_qt_set_app_id');
    if (hasAppId) qt.void.nicotine_qt_set_app_id(app.id);
    const icon = registerAppIcon(app);
    if (icon && hasNativeSymbol(library, 'nicotine_qt_set_icon'))
      qt.void.nicotine_qt_set_icon(icon.path);
    if (hasNativeSymbol(library, 'nicotine_qt_set_geometry_observer')) {
      const c = Native.library('libc.so.6');
      app.placementCallback = Native.callback.void(null, null, app.guarded((frame, area) => {
        const input = new Int32Array(4), available = new Int32Array(4);
        c.void.memcpy(input.buffer, frame, 16n); c.void.memcpy(available.buffer, area, 16n);
        const output = new Int32Array(app.placeWindow(Array.from(input), Array.from(available)));
        c.void.memcpy(frame, output.buffer, 16n);
      }));
      qt.void.nicotine_qt_set_placement(app.placementCallback);
      app.geometryCallback = Native.callback.void(null, app.guarded(frame => {
        const values = new Int32Array(4);
        c.void.memcpy(values.buffer, frame, 16n);
        app.recordWindowGeometry(Array.from(values));
      }));
      qt.void.nicotine_qt_set_geometry_observer(app.geometryCallback);
    }
    app.quit = qt.void.nicotine_qt_quit;
    app.raise = () => qt.void.nicotine_qt_raise();
    app.requestDraw = qt.void.nicotine_qt_request_draw;
    app.rescheduleTick = () => {
      const delay = app.reloadDelay(app.tickDelay());
      qt.void.nicotine_qt_set_tick_interval(Number.isFinite(delay) ? Math.max(1, Math.ceil(delay)) : -1);
    };
    app.state.topmost = !!qt.nicotine_qt_get_topmost();
    app.setTopmost = (value) => qt.void.nicotine_qt_set_topmost(Number(value));
    const paint = Native.callback.void(null, 0, 0, 0, (data, surfaceWidth, surfaceHeight, stride) => {
        const surface = cairo.ptr.cairo_image_surface_create_for_data(
          data,
          0,
          surfaceWidth,
          surfaceHeight,
          stride,
        );
        app.drawing.paintSurface(surface, surfaceWidth, surfaceHeight);
      },
    );
    if (hasNativeSymbol(library, 'nicotine_qt_enable_text_input')) {
      const changed = Native.callback.void('', value => {
        app.state.edit = value || '';
        app.requestDraw();
      });
      const accepted = Native.callback.void(app.acceptText);
      const rejected = Native.callback.void(app.cancelText);
      qt.void.nicotine_qt_enable_text_input(changed, accepted, rejected);
      app.nativeTextInput = true;
      app.openTextEditor = () => qt.void.nicotine_qt_show_text_input(app.state.edit);
      app.closeTextEditor = () => qt.void.nicotine_qt_hide_text_input();
    }
    qt.nicotine_qt_run(
      paint,
      Native.callback.void(0.0, 0.0, app.click),
      Native.callback.void(0, app.key),
      Native.callback.void(() => {
        app.pollReload();
        if (!app.reloadMonitor?.requested) { app.tick(); app.rescheduleTick(); }
      }),
    );
  }
}
