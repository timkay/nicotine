export * from '../../diagnostics-channel.js';
import api from '../../diagnostics-channel.js';
import { register } from '../registry.js';
export default api;
register('diagnostics_channel', api);
