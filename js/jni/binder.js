// A one-shot AIDL callback carrying a nullable Bundle. Binder recycles the
// Parcel as soon as onTransact returns. Read it on the calling thread and
// deliver only the resulting Bundle to the JavaScript owner thread.
import {Java} from './java.js';
import {loadSubclass} from './subclass.js';

const binder = 'Landroid/os/Binder;', parcel = 'Landroid/os/Parcel;';
const atomic = 'Ljava/util/concurrent/atomic/AtomicReference;';
const string = 'Ljava/lang/String;';
const classes = new Map();

function replyClass(transaction, uid) {
  const key = transaction + '/' + uid;
  if (classes.has(key)) return classes.get(key);
  const mailbox = {type:atomic, prepare(add) {
    const caller = add(binder,'getCallingUid','I',[]);
    const descriptor = add(binder,'getInterfaceDescriptor',string,[]);
    const enforce = add(parcel,'enforceInterface','V',[string]);
    const present = add(parcel,'readInt','I',[]);
    const bundle = add(parcel,'readBundle','Landroid/os/Bundle;',[]);
    const save = add(atomic,'compareAndSet','Z',['Ljava/lang/Object;','Ljava/lang/Object;']);
    // v0..v2 scratch, v3 this, v4 transaction, v5 data, v6 reply, v7 flags.
    return (asm, methods) => {
      const {code} = asm, reject = [];
      function unlessEqual(a,b) {
        reject.push(code.length);
        code.push(0x33 | a << 8 | b << 12, 0); // if-ne
      }
      asm.constant(0,transaction);
      unlessEqual(0,4);
      asm.invoke(0x77,methods.get(caller),0,0);
      asm.result(0);
      code.push(0x14 | 1 << 8, uid & 65535, uid >>> 16); // const v1, uid
      unlessEqual(0,1);
      asm.invoke(0x74,methods.get(descriptor),3,1);
      asm.result(1,'object');
      asm.move(0,5,'object');
      asm.invoke(0x74,methods.get(enforce),0,2);
      asm.invoke(0x74,methods.get(present),5,1);
      asm.result(0);
      asm.constant(1,1);
      unlessEqual(0,1);
      asm.invoke(0x74,methods.get(bundle),5,1);
      asm.result(2,'object');
      code.push(0x54 | 3 << 12, 0); // iget-object v0, this, callback
      asm.constant(1,0);
      asm.invoke(0x74,methods.get(save),0,3);
      asm.result(0);
      asm.finish('value',0);
      for (const at of reject) code[at+1] = code.length - at;
      asm.constant(0,0);
      asm.finish('value',0);
    };
  }};
  const result = loadSubclass({parent:binder, constructors:[{args:[]}], mailbox,
    methods:[{name:'onTransact',args:['I',parcel,parcel,'I'],result:'Z'}]});
  classes.set(key,result);
  return result;
}

export function bundleReply(descriptor, transaction, uid) {
  if (!Number.isInteger(transaction) || transaction < 1 || transaction > 32767 ||
      !Number.isInteger(uid) || uid < 0 || uid > 2147483647) throw Error('Invalid Binder reply identity');
  const {type} = replyClass(transaction, uid);
  const ref = Java.type('java/util/concurrent/atomic/AtomicReference');
  const slot = ref.constructor('()V')();
  let object;
  try {
    object = type.constructor('(' + atomic + ')V')(slot);
    Java.type('android/os/Binder').method('attachInterface','(Landroid/os/IInterface;Ljava/lang/String;)V')
      (object,null,descriptor);
    return {object, poll:()=>ref.method('get','()Ljava/lang/Object;')(slot),
      close() { Java.release(object); Java.release(slot); }};
  } catch (error) {
    if (object) Java.release(object);
    Java.release(slot);
    throw error;
  }
}
