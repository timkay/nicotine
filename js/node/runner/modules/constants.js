// Legacy node:constants surface, composed from the implemented modern APIs.
// Unsupported native flags are absent, never guessed from another OS.
import { constants as filesystem } from './fs.js';
import { constants as operatingSystem } from './os.js';
import { register } from '../registry.js';

const constants = {...operatingSystem.errno, ...filesystem};
export const {F_OK, R_OK, W_OK, X_OK} = constants;
export default constants;
register('constants', constants);
