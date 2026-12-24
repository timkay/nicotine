export * from '../../events.js';
import api from '../../events.js';
import { register } from '../registry.js';
export default api;
register('events', api);
