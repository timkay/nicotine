export * from '../../stream.js';
import api from '../../stream.js';
import { register } from '../registry.js';
export default api;
register('stream', api);
