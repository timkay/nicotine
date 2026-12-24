export * from '../../http2.js';
import api from '../../http2.js';
import { register } from '../registry.js';
export default api;
register('http2', api);
