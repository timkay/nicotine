import { promises } from './fs.js';
import { register } from '../registry.js';

export const open = promises.open;
export const readFile = promises.readFile;
export const writeFile = promises.writeFile;
export const mkdir = promises.mkdir;
export const rm = promises.rm;
export const readdir = promises.readdir;
export const stat = promises.stat;
export const lstat = promises.lstat;
export const realpath = promises.realpath;
export const unlink = promises.unlink;
export const rename = promises.rename;
export const access = promises.access;
export const chmod = promises.chmod;
export const rmdir = promises.rmdir;
export default promises;
register('fs/promises', promises);
