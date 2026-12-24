// Android owns process launch and suspension; it does not support desktop detach.
export class Adapter {
  spawn() { throw Error('Android launches applications through Activities.'); }
  exit() { throw Error('Android owns the app process lifecycle.'); }
}
