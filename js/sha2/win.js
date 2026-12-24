let api;
// bcrypt.h defines these SHA-256 and SHA-512 CNG pseudo-handles on Windows 10+.
const algorithms = {256: 0x41n, 512: 0x61n};

function create(bits) {
  api ||= Native.library('bcrypt.dll');
  const handle = new BigUint64Array(1);
  if (api.BCryptCreateHash(algorithms[bits], handle.buffer, null, 0, null, 0, 0))
    throw Error('Cannot initialize SHA-' + bits);
  return handle[0];
}

function update(context, data, size) {
  return api.BCryptHashData(context, data, size, 0) === 0;
}

function finish(context, output) {
  return api.BCryptFinishHash(context, output, output.byteLength, 0) === 0;
}

function release(context) { api.BCryptDestroyHash(context); }

export const adapter = {create, update, finish, release};
