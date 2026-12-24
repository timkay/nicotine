export * from '../../tls.js';
import api from '../../tls.js';
import { register } from '../registry.js';
export default api;
register('tls', api);
