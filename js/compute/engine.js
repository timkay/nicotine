// An engine prepares one app-defined implementation of a workload.
export class ComputeEngine {
  constructor(id) { this.id = id; }

  implementation(workload) { return workload.implementations?.[this.id]; }

  async probe(workload) {
    return {available: false, compatible: false, reason: 'Engine not implemented'};
  }

  async prepare(workload) { throw new Error('Engine not implemented: ' + this.id); }
}

// Only engines explicitly supplied by the app are considered, in this order.
export async function prepareCompute(workload, engines) {
  const attempts = [];
  for (const engine of engines) {
    const attempt = {engine: engine.id, stage: 'probe'};
    attempts.push(attempt);
    try {
      Object.assign(attempt, await engine.probe(workload));
      if (!attempt.available || !attempt.compatible) continue;
      attempt.stage = 'prepare';
      const task = await engine.prepare(workload);
      attempt.stage = 'ready';
      return {engine: engine.id, attempts, task};
    } catch (error) {
      attempt.reason = String(error.message || error);
    }
  }
  const error = new Error('No compute engine can prepare ' + (workload.id || 'workload') +
    ': ' + attempts.map(item => item.engine + ': ' + item.reason).join('; '));
  error.attempts = attempts;
  throw error;
}
