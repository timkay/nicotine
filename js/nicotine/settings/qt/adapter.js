import { Storage } from '../../storage.js';
import { File } from '../../file.js';
import { nativeArguments } from '../../process.js';
import { Adapter as LinuxProcess } from '../../reload/linux.js';
import { settingsAsset } from '../assets.js';

// The installed QML host supplies Qt controls; this process owns all settings
// writes and validates every process action. No browser is involved.
export function run(model) {
  const storage = new Storage(), c = storage.libc, glib = Native.library('libglib-2.0.so.0');
  let program;
  const override = storage.environment('NICOTINE_QML');
  for (const candidate of override ? [override] : ['/usr/lib/qt6/bin/qml', 'qml6', 'qml']) {
    const found = glib.ptr.g_find_program_in_path(candidate);
    if (Native.isNull(found)) continue;
    glib.void.g_free(found); program = candidate; break;
  }
  if (!program) throw Error('Native Settings needs Qt 6 QML, Qt Quick Controls and Qt.labs.settings.');
  const folder = storage.userDirectory() + '/settings-qt-' + c.getpid();
  const statePath = folder + '/state.ini', requestPath = folder + '/request.ini', path = folder + '/Settings.qml';
  let pid = 0, previous = '', token = 0, confirmation = null, nextRefresh = 0;
  const process = new LinuxProcess(), status = new Int32Array(1);
  function publish() {
    const state = {...model.snapshot(), ack:token, confirmation:confirmation?.text || '', confirmationTitle:confirmation?.title || '', confirmationButton:confirmation?.button || ''};
    const text = '[General]\nsnapshot=' + encodeURIComponent(JSON.stringify(state)) + '\n';
    if (text !== previous) { storage.writeText(statePath, text); previous = text; }
  }
  try {
    storage.writeText(path, settingsAsset('qt/NativeSettings.qml').text().replace('property string geometryPath: ""', 'property string geometryPath: ' + JSON.stringify(storage.userDirectory() + '/settings-window.ini')));
    storage.writeText(requestPath, '[General]\n'); publish();
    const argv = nativeArguments([program, path]), output = new Int32Array(1), parent = c.getpid();
    const setup = Native.callback.void(null, () => {
      c.prctl.variadic(1)(1, 15n, 0n, 0n, 0n);
      if (c.getppid() !== parent) c.kill(c.getpid(), 15);
    });
    if (!glib.g_spawn_async(null, argv.pointers.buffer, null, 2 | 4, setup, null, output.buffer, null)) throw Error('Cannot start Qt Settings.');
    pid = output[0];
    for (;;) {
      const result = process.waitChild(pid, status, 1);
      if (result !== 0) {
        pid = 0;
        if (result < 0) throw Error('Cannot wait for Qt Settings.');
        if (status[0]) throw Error('Qt Settings exited unexpectedly. Check installed Qt Quick Controls and Qt.labs.settings modules.');
      }
      const previousToken = token;
      const encoded = File.open(requestPath).text().match(/^events=([^\r\n]+)$/m)?.[1];
      if (encoded && encoded.length < 65536) {
        let events = [];
        try { events = JSON.parse(decodeURIComponent(encoded)); } catch (_) {}
        if (Array.isArray(events) && events.length <= 64) for (const event of events) {
          if (!event || !Number.isSafeInteger(event.token) || event.token <= token) continue;
          token = event.token;
          if (event.id === 'quit-all') confirmation = model.confirmation();
          else if (event.id === 'confirm-action') {
            if (confirmation) model.act(confirmation.action, confirmation.keys);
            confirmation = null;
          } else if (event.id === 'cancel-confirmation') confirmation = null;
          else if (event.id !== 'quit-confirmed' && typeof event.id === 'string') model.act(event.id, event.value);
        }
      }
      // A click can write a request and close Qt between polls. Read its final
      // events before deleting the transport files.
      if (!pid) break;
      if (token !== previousToken || Date.now() >= nextRefresh) { publish(); nextRefresh = Date.now() + 1000; }
      c.usleep(100000);
    }
  } finally {
    model.report?.close();
    if (pid && process.waitChild(pid, status, 1) === 0) {
      c.kill(pid, 15);
      process.waitChild(pid, status, 0);
    }
    for (const file of [path, statePath, requestPath]) c.unlink(file);
    c.rmdir(folder);
  }
}
