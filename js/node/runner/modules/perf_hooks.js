import { register } from '../registry.js';

// The runtime already provides the native monotonic performance.now() clock.
export const performance = globalThis.performance;
const api = {performance};
export default api;
register('perf_hooks', api);
