import {Java} from '../../../jni/java.js';

// Run on a worker: Android's Bluetooth calls and the waits must not be held
// up by the UI thread. A generation change means the connection was stopped.
export default function sendKeyboard(input, [generation, busy, closed, hid, computer]) {
  const hidType = Java.type('android/bluetooth/BluetoothHidDevice');
  const thread = Java.type('java/lang/Thread');
  const getGeneration = Java.type('java/util/concurrent/atomic/AtomicInteger').method('get', '()I');
  const getFlag = Java.type('java/util/concurrent/atomic/AtomicBoolean').method('get', '()Z');
  const send = hidType.method('sendReport', '(Landroid/bluetooth/BluetoothDevice;I[B)Z');
  const wait = thread.staticMethod('sleep', '(J)V');
  const active = () => getGeneration(generation) === input.generation && !getFlag(closed) && getFlag(busy);
  const report = values => {
    const data = Java.array('[B', values);
    try {
      return send(hid, computer, 0, data);
    }
    finally { Java.release(data); }
  };
  try {
    const pairs = input.reports;
    const count = pairs.length / 2 + (input.enter ? 1 : 0);
    for (let index = 0; index < count; index++) {
      if (!active()) return 'cancelled';
      const modifier = index * 2 < pairs.length ? pairs[index * 2] : 0;
      const key = index * 2 < pairs.length ? pairs[index * 2 + 1] : 40;
      if (!report([modifier, 0, key, 0, 0, 0, 0, 0])) return 'press-failed';
      wait(10n);
      if (!active()) return 'cancelled';
      if (!report([0, 0, 0, 0, 0, 0, 0, 0])) return 'release-failed';
      wait(15n);
    }
    return active() ? 'sent' : 'cancelled';
  } finally { input.reports.fill(0); }
}
