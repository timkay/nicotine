import { Java } from '../../jni/java.js';

const type = Java.type('org/nicotine/notifications/Notifications');
export class Notifications {
  constructor(app, id, title) {
    this.app = app;
    this.id = id;
    type.staticMethod('register', '(Landroid/app/Activity;Ljava/lang/String;Ljava/lang/String;)V')(
      Java.host, id, title);
  }
  token() { return type.staticMethod('token', '(Landroid/content/Context;)Ljava/lang/String;')(Java.host); }
  show(peer) {
    type.staticMethod('show', '(Landroid/content/Context;Ljava/lang/String;Ljava/lang/String;)V')(
      Java.host, this.id, peer);
  }
  takePeer() {
    return type.staticMethod('takePeer', '(Landroid/app/Activity;)Ljava/lang/String;')(Java.host);
  }
}
