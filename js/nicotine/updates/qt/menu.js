import { File } from '../../file.js';
import { Storage } from '../../storage.js';

const actions = new Set(['follow-global', 'auto-update', 'prompt-update', 'check-updates', 'update-now', 'update-anyway', 'open-settings', 'open-source']);

// QML uses installed native controls. The parent owns policy and sends an INI
// snapshot only when values change. The menu reads it even while Settings is closed.
export class QtUpdateMenu {
  constructor(app, directory) {
    this.app = app;
    this.storage = new Storage();
    this.statePath = directory + '/updates.ini';
    this.requestPath = directory + '/update-request.ini';
    this.componentPath = directory + '/UpdateMenu.qml';
    try {
      this.storage.writeText(this.componentPath, File.fromModule(import.meta, './UpdateMenu.qml').text());
      this.storage.writeText(this.requestPath, '[General]\n');
      this.token = 0;
      this.publish();
    } catch (error) { this.close(); throw error; }
  }
  publish() {
    const snapshot = {...this.app.updates?.state, menu:this.app.updateMenuItems?.[0], ack:this.token};
    // URI encoding keeps quotes, commas and newlines out of QSettings syntax.
    const text = '[General]\nsnapshot=' + encodeURIComponent(JSON.stringify(snapshot)) + '\n';
    if (text !== this.previous) { this.storage.writeText(this.statePath, text); this.previous = text; }
  }
  poll() {
    let text;
    try { text = File.open(this.requestPath).text(); } catch (_) { return; }
    const encoded = text.match(/^events=([^\r\n]+)$/m)?.[1];
    if (encoded && encoded.length <= 32768) {
      let events;
      try { events = JSON.parse(decodeURIComponent(encoded)); } catch (_) { events = []; }
      if (Array.isArray(events) && events.length <= 64) for (const event of events) {
        if (!event || !Number.isSafeInteger(event.token) || event.token <= this.token) continue;
        this.token = event.token;
        if (event.action === 'open-dialog') this.visible = true;
        else if (event.action === 'close-dialog') this.visible = false;
        else if (actions.has(event.action)) this.app.updateAction(event.action);
      }
    }
    this.publish();
  }
  close() {
    for (const path of [this.statePath, this.requestPath, this.componentPath]) this.storage.libc.unlink(path);
  }
}
