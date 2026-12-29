import {Java} from '../../jni/java.js';
import {loadSubclass} from '../../jni/subclass.js';

let executorClass;
export function mainExecutor(activity, sdk) {
  if (sdk >= 28) return Java.type('android/content/Context')
    .method('getMainExecutor','()Ljava/util/concurrent/Executor;')(activity);
  // Android 8 has Handler.post but no Context.getMainExecutor. Keep execute()
  // entirely on the Java side until the Handler delivers the Runnable.
  const handler = 'Landroid/os/Handler;', runnable = 'Ljava/lang/Runnable;';
  executorClass ??= loadSubclass({
    parent:'Ljava/lang/Object;', implementsType:'Ljava/util/concurrent/Executor;',
    constructors:[{args:[]}], methods:[{name:'execute',args:[runnable],result:'V'}],
    mailbox:{type:handler, prepare(add) {
      const post = add(handler,'post','Z',[runnable]);
      return (asm, methods) => {
        // v3 is this, v4 is the Runnable. Read the stored Handler into v0.
        asm.code.push(0x54 | 3 << 12, 0);
        asm.move(1,4,'object');
        asm.invoke(0x74,methods.get(post),0,2);
        asm.finish();
      };
    }},
  });
  const looper = Java.type('android/os/Looper').staticMethod('getMainLooper','()Landroid/os/Looper;')();
  let queue;
  try {
    queue = Java.type('android/os/Handler').constructor('(Landroid/os/Looper;)V')(looper);
    return executorClass.type.constructor('(' + handler + ')V')(queue);
  } finally { if (queue) Java.release(queue); Java.release(looper); }
}
