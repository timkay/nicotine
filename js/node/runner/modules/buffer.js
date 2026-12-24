import { Blob, File } from '../../blob.js';
export { Blob, File };
export * from '../../buffer.js';
import bufferApi from '../../buffer.js';
import { register } from '../registry.js';
const api = {...bufferApi, Blob, File};
export default api;
register('buffer', api);
