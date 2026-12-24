export * from '../../https.js';
import api from '../../https.js';
import { register } from '../registry.js';
export default api;
register('https', api);
