export * from '../../net.js';
import api from '../../net.js';
import { register } from '../registry.js';
export default api;
register('net', api);
