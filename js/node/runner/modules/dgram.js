export * from '../../dgram.js';
import api from '../../dgram.js';
import { register } from '../registry.js';
export default api;
register('dgram', api);
