export * from '../../querystring.js';
import api from '../../querystring.js';
import { register } from '../registry.js';
export default api;
register('querystring', api);
