export * from '../../worker-threads.js';
import api from '../../worker-threads.js';
import { register } from '../registry.js';
export default api;
register('worker_threads', api);
