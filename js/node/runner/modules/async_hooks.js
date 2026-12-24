export * from '../../async-hooks.js';
import api from '../../async-hooks.js';
import {register} from '../registry.js';
export default api;
register('async_hooks', api);
