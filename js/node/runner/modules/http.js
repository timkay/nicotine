export * from '../../http.js';
import api from '../../http.js';
import { register } from '../registry.js';
export default api;
register('http', api);
