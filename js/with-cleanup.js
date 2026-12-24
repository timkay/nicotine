// Keep synchronous operations synchronous, and retain resources until returned
// promises settle. Synchronous cleanup runs once. An operation failure remains the primary
// error if cleanup also fails; cleanup failures otherwise propagate normally.
export function withCleanup(operation, cleanup) {
  const finish = value => { cleanup(); return value; };
  const fail = error => {
    try { cleanup(); } finally { throw error; }
  };
  let result;
  try {
    result = operation();
    if (typeof result?.then === 'function') return Promise.resolve(result).then(finish, fail);
  } catch (error) { return fail(error); }
  return finish(result);
}
