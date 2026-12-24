import { WebViewWindow } from '../webview-window.js';
import { File } from '../file.js';
import { appHeaderBarDocument } from '../app-header/header.js';

export class LogWindow extends WebViewWindow {
  constructor(parent, adapter) {
    super({adapter, id:parent.id + '-log', identifier:parent.identifier,
      title:parent.title + ' log', url:'https://logs.nicotine.invalid/', page:() => {},
      documentHTML:'', chrome:['android','ios'].includes(nicotine.platform) ? null : 'custom',
      reload:false, parent, cascade:false, dockable:false});
    this.log = parent.applicationLog;
    this.state.width = 900;
    this.state.height = 600;
    this.minimumWindowSize = [420, 260];
  }
  run() {
    this.documentHTML = appHeaderBarDocument(File.fromModule(import.meta, './index.html').text(), this.title, {windowControls:true})
      .replace('/* log:page */', () => File.fromModule(import.meta, './page.js').text());
    super.run();
  }
  send(value) {
    this.evaluate('window.logReceive(' + JSON.stringify(value).replaceAll('<', '\\u003c') + ');');
  }
  refresh(force = false) {
    if (!this.pageReady || !force && Date.now() < (this.nextLogPoll || 0)) return;
    this.nextLogPoll = Date.now() + 1000;
    try {
      const text = this.log?.read() || '';
      if (force || text !== this.lastText) {
        this.send({text});
        this.lastText = text;
      }
      return true;
    } catch (error) {
      this.lastText = undefined;
      this.send({error:error.message});
    }
  }
  pollReload() { super.pollReload(); this.refresh(); }
  handleMessage(text) {
    try {
      const {action} = JSON.parse(text);
      if (action === 'ready') { this.pageReady = true; this.refresh(true); }
      else if (action === 'clear') {
        if (!this.log) throw Error('Application log is unavailable');
        this.log.clear();
        if (this.refresh(true)) this.send({cleared:true});
      }
      else if (action === 'quit') this.quit();
      else throw Error('Unknown log action');
    } catch (error) { this.send({error:error.message}); }
  }
}
