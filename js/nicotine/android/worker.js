import {File} from '../file.js';

// A worker receives and returns JSON values. Its JavaScript runtime and JNI
// objects are separate from the calling engine and cannot touch Android UI.
export class Worker {
  constructor(entry, input, references = [], modulePaths = null) {
    if (!nicotine.packaged) throw Error('Android workers require a bundled app');
    const modules = {};
    const files = File.directory().files;
    const paths = modulePaths ?? Object.keys(files);
    if (!Array.isArray(paths) || !paths.includes(entry)) throw Error('Worker modules must include the entry');
    for (const path of paths) {
      if (typeof path !== 'string' || !files[path]) throw Error('Worker module is not bundled: ' + path);
      if (/\.m?js$/.test(path)) modules[path] = File.bundled(path).text();
    }
    this.id = __jni.workerStart(JSON.stringify(modules), entry, JSON.stringify(input), references);
  }
  poll() {
    if (this.id === null) throw Error('Worker is closed');
    try {
      const result = __jni.workerPoll(this.id);
      if (result !== undefined) this.id = null;
      return result;
    } catch (error) {
      this.id = null;
      throw error;
    }
  }
  cancel() {
    if (this.id !== null) __jni.workerCancel(this.id);
  }
}
