import { outputPointer, memoryReader, wide, wideText } from './text.js';
import { comDispatch, comGuid, comNoop, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, E_NOINTERFACE, IUNKNOWN, RPC_E_CHANGED_MODE } from './com-windows.js';

const FILE_OPEN = '{dc1c5a9c-e88a-4dde-a5a1-60f82a20aef7}';
const FILE_OPEN_INTERFACE = '{d57c7288-d4ad-4768-be02-9d969532d960}';
const SHELL_ITEM = '{43826d1e-e718-42ee-bc55-a1e261c37bfe}';
const EVENTS = '{973510db-7d7f-452b-8975-74a85828d354}';
const CANCELLED = 0x800704c7;
const SIGDN_FILESYSPATH = 0x80058000;
const FOS_NOCHANGEDIR = 0x8;
const FOS_PICKFOLDERS = 0x20;
const FOS_FORCEFILESYSTEM = 0x40;
const FOS_PATHMUSTEXIST = 0x800;
const FOS_FILEMUSTEXIST = 0x1000;
const RELEASE = 2;
const SHOW = 3;
const SET_FILE_TYPES = 4;
const GET_DISPLAY_NAME = 5;
const ADVISE = 7;
const UNADVISE = 8;
const SET_OPTIONS = 9;
const GET_OPTIONS = 10;
const SET_FOLDER = 12;
const GET_FOLDER = 13;
const SET_TITLE = 17;
const GET_RESULT = 20;
const QUERY_INTERFACE = 0;
const ADD_REF = 1;
const ON_FILE_OK = 3;
const ON_FOLDER_CHANGING = 4;
const ON_FOLDER_CHANGE = 5;
const ON_SELECTION_CHANGE = 6;
const ON_SHARE_VIOLATION = 7;
const ON_TYPE_CHANGE = 8;
const ON_OVERWRITE = 9;
const defaultResponse = new Uint32Array(1);
const folders = new Map();
let events = null;
let retainedEvents = null;

function dispatch(automation, instance, slot, ...args) {
  const invoked = comDispatch(automation, instance, slot, ...args);
  if (invoked.call < 0) throw Error(`Cannot call the file dialog (0x${(invoked.call >>> 0).toString(16)})`);
  return invoked.result;
}

function check(status, action) {
  if (status < 0) throw Error(`${action} (0x${(status >>> 0).toString(16)})`);
}

function dialogAddress(pointer) {
  return typeof pointer === 'bigint' ? pointer : Native.address(pointer);
}

// OnFolderChange receives the IFileDialog interface. CoCreateInstance returned
// IFileOpenDialog. Those pointers can differ for one object. IUnknown is the
// stable identity, so folder events stay with the dialog that created them.
function comIdentity(automation, pointer) {
  const out = new ArrayBuffer(8);
  if (dispatch(automation, pointer, QUERY_INTERFACE, comGuid(IUNKNOWN), out) < 0) return dialogAddress(pointer);
  const identity = outputPointer(out);
  try { dispatch(automation, identity, RELEASE); }
  catch (error) { console.error('File dialog identity:', error.message || String(error)); }
  return dialogAddress(identity);
}

// IFileOpenDialog is the current Explorer open dialog. GetOpenFileNameW is the
// older common dialog and stays available only for callers that still use it.
// filters: [{name: 'Images', pattern: '*.png;*.jpg'}, ...]. Folder pickers
// ignore filters. Omit filters to leave the chooser unrestricted.
// COMDLG_FILTERSPEC layout and folder restriction:
// https://learn.microsoft.com/en-us/windows/win32/api/shobjidl_core/nf-shobjidl_core-ifiledialog-setfiletypes
export function openFileDialog({title = 'Open', directory = '', folder = false, owner, filters = [], onDirectory} = {}) {
  const filterStrings = folder ? [] : filters.flatMap(({name, pattern}) => {
    if (typeof name !== 'string' || typeof pattern !== 'string' || !name || !pattern || name.includes('\0') || pattern.includes('\0'))
      throw Error('File filters need a nonempty name and pattern without NUL characters');
    return [wide(name), wide(pattern)];
  });
  const filterRecords = new BigUint64Array(filterStrings.map(value => Native.address(value)));
  const ole = Native.library('ole32.dll');
  const automation = Native.library('oleaut32.dll');
  const shell = Native.library('shell32.dll');
  const user = Native.library('user32.dll');
  const libc = Native.library('ucrtbase.dll');
  const read = memoryReader(libc);
  const initialized = ole.CoInitializeEx(null, COINIT_APARTMENTTHREADED);
  if ((initialized >>> 0) === RPC_E_CHANGED_MODE) throw Error('The file dialog needs this thread\'s existing COM apartment');
  if (initialized < 0) check(initialized, 'Cannot start the file dialog');
  function release(item) {
    try { dispatch(automation, item, RELEASE); }
    catch (error) { console.error('File dialog release:', error.message || String(error)); }
  }
  function displayName(item) {
    const out = new ArrayBuffer(8);
    check(dispatch(automation, item, GET_DISPLAY_NAME, SIGDN_FILESYSPATH, out), 'Cannot read the selected path');
    const text = outputPointer(out);
    try {
      const length = Native.library('kernel32.dll').lstrlenW(text);
      return wideText(read(text, (length + 1) * 2));
    } finally { ole.void.CoTaskMemFree(text); }
  }
  function publish(current) {
    const out = new ArrayBuffer(8);
    check(dispatch(automation, current, GET_FOLDER, out), 'Cannot read the dialog folder');
    const item = outputPointer(out);
    try {
      const path = displayName(item);
      if (path) onDirectory?.(path);
    } finally { release(item); }
  }
  let dialog = null, cookie = 0, advised = false, watched = null;
  try {
    const created = new ArrayBuffer(8);
    check(ole.CoCreateInstance(comGuid(FILE_OPEN), null, CLSCTX_INPROC_SERVER, comGuid(FILE_OPEN_INTERFACE), created), 'Cannot create the file dialog');
    dialog = outputPointer(created);
    const options = new Uint32Array(1);
    check(dispatch(automation, dialog, GET_OPTIONS, options.buffer), 'Cannot read file dialog options');
    // SetOptions replaces the whole set. Keep the dialog's defaults, drop the
    // file-or-folder bit that does not apply, and require a real filesystem path.
    const mode = folder ? FOS_PICKFOLDERS : FOS_FILEMUSTEXIST;
    const flags = (options[0] & ~(folder ? FOS_FILEMUSTEXIST : FOS_PICKFOLDERS)) | FOS_NOCHANGEDIR | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST | mode;
    check(dispatch(automation, dialog, SET_OPTIONS, flags), 'Cannot configure the file dialog');
    if (filterStrings.length)
      check(dispatch(automation, dialog, SET_FILE_TYPES, filterStrings.length / 2, filterRecords.buffer), 'Cannot set file dialog filters');
    check(dispatch(automation, dialog, SET_TITLE, wide(title)), 'Cannot set the file dialog title');
    if (directory) {
      const itemOut = new ArrayBuffer(8);
      if (shell.SHCreateItemFromParsingName(wide(directory), null, comGuid(SHELL_ITEM), itemOut) >= 0) {
        const item = outputPointer(itemOut);
        try { check(dispatch(automation, dialog, SET_FOLDER, item), 'Cannot open the saved folder'); }
        finally { release(item); }
      }
    }
    const cookieOut = new Uint32Array(1);
    watched = comIdentity(automation, dialog);
    folders.set(watched, publish);
    check(dispatch(automation, dialog, ADVISE, dialogEvents(ole, libc), cookieOut.buffer), 'Cannot watch the file dialog folder');
    advised = true;
    cookie = cookieOut[0];
    const parent = owner === undefined ? user.ptr.GetActiveWindow() : owner;
    const shown = dispatch(automation, dialog, SHOW, !parent || Native.isNull(parent) ? 0n : parent);
    if ((shown >>> 0) === CANCELLED) return null;
    check(shown, 'The file dialog failed');
    const chosen = new ArrayBuffer(8);
    check(dispatch(automation, dialog, GET_RESULT, chosen), 'Cannot read the selected file');
    const item = outputPointer(chosen);
    try { return displayName(item); }
    finally { release(item); }
  } finally {
    if (dialog && advised) {
      try { check(dispatch(automation, dialog, UNADVISE, cookie), 'Cannot stop file dialog events'); }
      catch (error) { console.error('File dialog cleanup:', error.message || String(error)); }
    }
    if (watched !== null) folders.delete(watched);
    if (dialog) release(dialog);
    // S_OK and S_FALSE both own one initialization count.
    if (initialized >= 0) ole.void.CoUninitialize();
  }
}

function dialogEvents(ole, libc) {
  if (events) return events;
  const identity = comGuid(EVENTS), unknown = comGuid(IUNKNOWN);
  let references = 1;
  const instance = new BigUint64Array(1);
  const accept = comNoop();
  const respond = Native.callback.i32(null, null, null, null, (_self, _dialog, _item, response) => {
    libc.ptr.memcpy(response, defaultResponse.buffer, 4n);
    return 0;
  });
  const methods = [];
  methods[QUERY_INTERFACE] = Native.callback.i32(null, null, null, (_self, requested, output) => {
    const matched = libc.memcmp(requested, identity, 16n) === 0 || libc.memcmp(requested, unknown, 16n) === 0;
    const address = new BigUint64Array([matched ? Native.address(instance.buffer) : 0n]);
    libc.ptr.memcpy(output, address.buffer, 8n);
    if (matched) references++;
    return matched ? 0 : E_NOINTERFACE;
  });
  methods[ADD_REF] = Native.callback.u32(null, () => ++references);
  methods[RELEASE] = Native.callback.u32(null, () => --references);
  methods[ON_FILE_OK] = accept;
  methods[ON_FOLDER_CHANGING] = accept;
  methods[ON_FOLDER_CHANGE] = Native.callback.i32(null, null, (_self, current) => {
    try { folders.get(comIdentity(Native.library('oleaut32.dll'), current))?.(current); }
    catch (error) { console.error('Cannot remember file dialog folder:', error.message || String(error)); }
    return 0;
  });
  methods[ON_SELECTION_CHANGE] = accept;
  methods[ON_SHARE_VIOLATION] = respond;
  methods[ON_TYPE_CHANGE] = accept;
  methods[ON_OVERWRITE] = respond;
  const vtable = new BigUint64Array(methods.map(method => Native.address(method)));
  instance[0] = Native.address(vtable.buffer);
  retainedEvents = {instance, vtable, methods, identity, unknown, accept, respond};
  events = retainedEvents.instance.buffer;
  return events;
}
