export * from '../../util.js';
import api from '../../util.js';
import { register } from '../registry.js';
export default api;
register('util', api);
