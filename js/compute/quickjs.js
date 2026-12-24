import { ComputeEngine } from './engine.js';

// Runs a normally imported, reviewable function in the host QuickJS context.
export class QuickJSEngine extends ComputeEngine {
  constructor() { super('quickjs'); }

  async probe(workload) {
    const compatible = typeof this.implementation(workload)?.run === 'function';
    return {available: true, compatible, reason: compatible ? '' : 'No QuickJS implementation'};
  }

  async prepare(workload) {
    const run = this.implementation(workload)?.run;
    if (typeof run !== 'function') throw new Error('No QuickJS implementation');
    let disposed = false;
    return {
      run(input) {
        if (disposed) throw new Error('Compute task is disposed');
        return run(input);
      },
      dispose() { disposed = true; },
    };
  }
}
