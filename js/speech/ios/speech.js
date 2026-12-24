export class Speech {
  constructor(app, ui) {
    this.app = app;
    this.ui = ui;
    const bundle = ui.object(ui.klass('NSBundle').ptr.mainBundle());
    const directory = ui.text(bundle.ptr.privateFrameworksPath());
    const path = directory + '/NicotineSpeech.framework/NicotineSpeech';
    if (Native.isNull(ui.system.ptr.dlopen(path, 2))) throw Error('Cannot load iOS speech component.');
    this.worker = ui.create('NicotineSpeech');
    this.waitingPermission = false;
    this.wanted = false;
  }
  start() {
    this.stop();
    this.wanted = true;
    this.app.beginUtterance();
    this.waitingPermission = true;
    this.worker.void.start();
    this.tick();
  }
  tick() {
    for (const event of JSON.parse(this.ui.text(this.worker.ptr.poll()))) {
      if (event.type === 'partial' || event.type === 'final') {
        if (event.text) this.app.heard(event.text,event.type === 'final');
        if (event.type === 'final') this.app.beginUtterance();
      } else {
        this.waitingPermission = event.type === 'permission';
        if (event.type === 'error') this.wanted = false;
        this.app.listening = event.type === 'listening';
        this.app.status = event.text;
        this.app.send();
      }
    }
  }
  stop(message = 'Stopped') {
    this.worker.void.stop();
    this.wanted = false;
    this.waitingPermission = false;
    this.app.listening = false;
    this.app.status = message;
    this.app.send();
  }
  chime() { this.worker.void.chime(); }
  close() { this.stop(); }
}
