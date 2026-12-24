import { register } from '../registry.js';
import { NodeError } from '../../errors.js';
import { encodeUTF8, decodeUTF8 } from '../../../utf8.js';

let library, memory;
function api() {
  const platform = nicotine.platform;
  const names = platform === 'windows' ? ['winsqlite3.dll', 'msvcrt.dll'] :
    platform === 'macos' ? ['/usr/lib/libsqlite3.dylib', '/usr/lib/libSystem.B.dylib'] :
    platform === 'linux' ? ['libsqlite3.so.0', 'libc.so.6'] : null;
  if (!names) unsupported('on this platform');
  memory ||= Native.library(names[1]);
  return library ||= Native.library(names[0]);
}
function failure(db, code) {
  const error = new Error(db ? api().str.sqlite3_errmsg(db) : 'SQLite error ' + code);
  error.code = 'ERR_SQLITE_ERROR'; error.errcode = code; return error;
}
function unsupported(name) { throw new NodeError('ERR_METHOD_NOT_IMPLEMENTED', 'node:sqlite ' + name + ' is not implemented'); }
function copy(pointer, length) {
  const bytes = new Uint8Array(length);
  if (length) memory.ptr.memcpy(bytes.buffer, pointer, BigInt(length));
  return bytes;
}
function checkString(value, name) {
  if (typeof value !== 'string' || value.includes('\0')) throw new TypeError(name + ' must be a string without NUL');
}
const cleanup = new FinalizationRegistry(state => {
  for (const stmt of state.statements) api().sqlite3_finalize(stmt);
  if (state.db) api().sqlite3_close_v2(state.db);
});
export class DatabaseSync {
  constructor(path, options = {}) {
    checkString(path, 'path');
    if (options === null || typeof options !== 'object') throw new TypeError('options must be an object');
    if (Object.keys(options).some(key => key !== 'readOnly')) unsupported('constructor options');
    if (options.readOnly !== undefined && typeof options.readOnly !== 'boolean') throw new TypeError('readOnly must be a boolean');
    const slot = new BigUint64Array(1), sqlite = api();
    const result = sqlite.sqlite3_open_v2(path, slot.buffer, options.readOnly ? 1 : 6, null);
    const db = slot[0] ? Native.pointer(slot[0]) : null;
    if (result !== 0) { const error = failure(db, result); if (db) sqlite.sqlite3_close_v2(db); throw error; }
    this.state = {db, statements: new Set()};
    cleanup.register(this, this.state, this);
  }
  prepare(sql) {
    this.check(); checkString(sql, 'sql');
    const slot = new BigUint64Array(1);
    const result = api().sqlite3_prepare_v2(this.state.db, sql, -1, slot.buffer, null);
    if (result !== 0) throw failure(this.state.db, result);
    if (!slot[0]) throw new Error('SQL did not produce a statement');
    const pointer = Native.pointer(slot[0]); this.state.statements.add(pointer);
    return new StatementSync(this, pointer);
  }
  exec(sql) {
    this.check(); checkString(sql, 'sql');
    const result = api().sqlite3_exec(this.state.db, sql, null, null, null);
    if (result !== 0) throw failure(this.state.db, result);
  }
  check() { if (!this.state.db) throw new NodeError('ERR_INVALID_STATE', 'database is not open'); }
  close() {
    this.check();
    for (const stmt of this.state.statements) api().sqlite3_finalize(stmt);
    this.state.statements.clear();
    const result = api().sqlite3_close(this.state.db);
    if (result !== 0) throw failure(this.state.db, result);
    this.state.db = null; cleanup.unregister(this);
  }
}
export class StatementSync {
  constructor(database, pointer) { this.database = database; this.pointer = pointer; this.bigints = false; }
  check() {
    if (!this.database.state.statements.has(this.pointer)) {
      const error = new Error('statement has been finalized');
      error.code = 'ERR_INVALID_STATE';
      throw error;
    }
    this.database.check();
  }
  setReadBigInts(value) { if (typeof value !== 'boolean') throw new TypeError('value must be a boolean'); this.check(); this.bigints = value; }
  bind(values) {
    const sqlite = api(), stmt = this.pointer;
    sqlite.sqlite3_clear_bindings(stmt);
    if (values.length > sqlite.sqlite3_bind_parameter_count(stmt)) {
      const error = new Error('column index out of range');
      error.code = 'ERR_SQLITE_ERROR';
      throw error;
    }
    for (let i = 0; i < values.length; i++) {
      const value = values[i], index = i + 1; let result;
      if (value === null) result = sqlite.sqlite3_bind_null(stmt, index);
      else if (typeof value === 'bigint') {
        if (value < -(1n << 63n) || value >= (1n << 63n)) {
          const error = new TypeError('BigInt value is too large to bind.');
          error.code = 'ERR_INVALID_ARG_VALUE';
          throw error;
        }
        result = sqlite.sqlite3_bind_int64(stmt, index, value);
      } else if (typeof value === 'number') result = sqlite.sqlite3_bind_double(stmt, index, Native.f64(value));
      else if (typeof value === 'string') {
        const bytes = encodeUTF8(value), buffer = new Uint8Array(bytes.length + 1); buffer.set(bytes);
        result = sqlite.sqlite3_bind_text(stmt, index, buffer.buffer, bytes.length, -1n);
      } else if (value instanceof Uint8Array) {
        const buffer = new Uint8Array(value.length || 1); buffer.set(value);
        result = sqlite.sqlite3_bind_blob(stmt, index, buffer.buffer, value.length, -1n);
      } else throw new TypeError('unsupported SQLite parameter');
      if (result !== 0) throw failure(this.database.state.db, result);
    }
  }
  query(values, first) {
    this.check(); const sqlite = api(), stmt = this.pointer, rows = [];
    try {
      this.bind(values);
      let status;
      while ((status = sqlite.sqlite3_step(stmt)) === 100) {
        const row = Object.create(null), count = sqlite.sqlite3_column_count(stmt);
        for (let i = 0; i < count; i++) {
          const name = sqlite.str.sqlite3_column_name(stmt, i), type = sqlite.sqlite3_column_type(stmt, i); let value;
          if (type === 1) {
            const n = sqlite.i64.sqlite3_column_int64(stmt, i);
            if (!this.bigints && (n > 9007199254740991n || n < -9007199254740991n)) {
              const error = new RangeError('Value is too large to be represented as a JavaScript number: ' + n);
              error.code = 'ERR_OUT_OF_RANGE';
              throw error;
            }
            value = this.bigints ? n : Number(n);
          } else if (type === 2) value = sqlite.f64.sqlite3_column_double(stmt, i);
          else if (type === 3 || type === 4) {
            const ptr = type === 3 ? sqlite.ptr.sqlite3_column_text(stmt, i) : sqlite.ptr.sqlite3_column_blob(stmt, i);
            const bytes = copy(ptr, sqlite.sqlite3_column_bytes(stmt, i));
            value = type === 3 ? decodeUTF8(bytes).split('\0', 1)[0] : bytes;
          } else value = null;
          row[name] = value;
        }
        rows.push(row);
        if (first) return row;
      }
      if (status !== 101) throw failure(this.database.state.db, status);
      return first ? undefined : rows;
    } finally { sqlite.sqlite3_reset(stmt); sqlite.sqlite3_clear_bindings(stmt); }
  }
  all(...values) { return this.query(values, false); }
  get(...values) { return this.query(values, true); }
  run(...values) {
    this.check();
    const sqlite = api(), stmt = this.pointer, db = this.database.state.db;
    try {
      this.bind(values);
      let status;
      while ((status = sqlite.sqlite3_step(stmt)) === 100) { /* discard rows */ }
      if (status !== 101) throw failure(db, status);
      const id = sqlite.i64.sqlite3_last_insert_rowid(db);
      const changes = sqlite.i64.sqlite3_changes64(db);
      if (!this.bigints && (id > 9007199254740991n || id < -9007199254740991n ||
          changes > 9007199254740991n || changes < -9007199254740991n))
        throw new RangeError('SQLite integer is outside the safe integer range');
      return Object.assign(Object.create(null), {
        lastInsertRowid: this.bigints ? id : Number(id),
        changes: this.bigints ? changes : Number(changes),
      });
    } finally { sqlite.sqlite3_reset(stmt); sqlite.sqlite3_clear_bindings(stmt); }
  }
  iterate() { return unsupported('StatementSync.iterate'); }
}
const sqlite = {DatabaseSync, StatementSync};
export default sqlite;
register('sqlite', sqlite);
