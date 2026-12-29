'use strict';
const { NodeError } = require('../../errors.js');

function same(actual, expected) {
  return JSON.stringify(actual) === JSON.stringify(expected);
}

function strictEqual(actual, expected, message) {
  if (!Object.is(actual, expected)) throw new NodeError('ERR_ASSERTION', message || 'strictEqual failed');
}
function deepStrictEqual(actual, expected, message) {
  if (!same(actual, expected)) throw new NodeError('ERR_ASSERTION', message || 'deepStrictEqual failed');
}
const equal = strictEqual;
const deepEqual = deepStrictEqual;
function ok(value, message) {
  if (!value) throw new NodeError('ERR_ASSERTION', message || 'falsy value');
}
function fail(message) { throw new NodeError('ERR_ASSERTION', message || 'failed'); }
function match(value, expression, message) {
  if (typeof value !== 'string' || !(expression instanceof RegExp))
    throw new TypeError('match requires a string and a regular expression');
  if (!expression.test(value)) throw new NodeError('ERR_ASSERTION', message || 'match failed');
}
function throws(block, expected, message) {
  if (typeof block !== 'function') throw new TypeError('throws requires a function');
  let error, caughtException = false;
  try { block(); } catch (caught) { error = caught; caughtException = true; }
  if (!caughtException) throw new NodeError('ERR_ASSERTION', message || 'Missing expected exception');
  if (typeof expected === 'string') { message = expected; expected = undefined; }
  const mismatch = () => { throw new NodeError('ERR_ASSERTION', message || 'Exception did not match'); };
  if (expected instanceof RegExp && !expected.test(String(error))) mismatch();
  if (typeof expected === 'function' && !(expected.prototype && error instanceof expected)) {
    if (expected === Error || expected.prototype instanceof Error || expected(error) !== true) mismatch();
  }
  if (expected && typeof expected === 'object' && !(expected instanceof RegExp)) {
    for (const key of Object.keys(expected)) if (!same(error?.[key], expected[key])) mismatch();
  }
}

module.exports = Object.assign(ok, {strictEqual, deepStrictEqual, equal, deepEqual, ok, fail, match, throws});
