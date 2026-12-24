// Loose executables share one engine icon. Give the shell a stable app identity
// and artwork for Start, running windows and pins. MSIX owns its registration.
import {comDispatch, comGuid} from './com-windows.js';
import {outputPointer, wide, wideText} from './text.js';
import {File} from './file.js';
import {Storage} from './storage.js';
import {applicationCommand} from './process.js';
import {quoteArgument} from './windows-arguments.js';
import {WindowProcess} from './window-process/win.js';
import {currentPackage} from './updates/package-windows.js';

const propertyStore = comGuid('{886d8eeb-8cf2-4446-8d02-cdba1dbdcf99}');
const appProperty = comGuid('{9f4c2855-9f79-4b39-a8d0-e1d42de1d5f3}');
const shellLink = comGuid('{00021401-0000-0000-c000-000000000046}');
const shellLinkW = comGuid('{000214f9-0000-0000-c000-000000000046}');
const persistFile = comGuid('{0000010b-0000-0000-c000-000000000046}');
let registered;

function check(status, operation) {
  if (status < 0) throw Error(operation + ' failed (0x' + (status >>> 0).toString(16) + ')');
}
function method(instance, slot, ...args) {
  const {call, result} = comDispatch(Native.library('oleaut32.dll'), instance, slot, ...args);
  check(call, 'Calling shell interface'); check(result, 'Shell method ' + slot);
}
function interfaceOf(instance, iid) {
  const out = new ArrayBuffer(8);
  method(instance, 0, iid, out);
  return outputPointer(out);
}
function setString(store, id, value) {
  const key = new Uint8Array(20);
  key.set(new Uint8Array(appProperty)); new DataView(key.buffer).setUint32(16, id, true);
  const string = wide(value), variant = new DataView(new ArrayBuffer(24));
  variant.setUint16(0, 31, true); // VT_LPWSTR, borrowed during SetValue
  variant.setBigUint64(8, Native.address(string), true);
  method(store, 6, key.buffer, variant.buffer);
}

function saveShortcut(path, pinned, registration) {
  const {id, executable, argumentsText, icon} = registration;
  const out = new ArrayBuffer(8);
  check(Native.library('ole32.dll').CoCreateInstance(shellLink, null, 1, shellLinkW, out), 'Create shell link');
  const link = outputPointer(out);
  try {
    const file = interfaceOf(link, persistFile);
    try {
      const exists = Native.library('kernel32.dll').u32.GetFileAttributesW(wide(path)) !== 0xffffffff;
      if (exists) {
        method(file, 5, wide(path), 2); // IPersistFile.Load, STGM_READWRITE
        const target = new ArrayBuffer(65536), args = new ArrayBuffer(65536);
        method(link, 3, target, 32768, null, 4); // SLGP_RAWPATH
        method(link, 10, args, 32768);
        const matches = wideText(target).toLowerCase() === executable.toLowerCase() && wideText(args) === argumentsText;
        if (pinned && !matches) return;
        const currentIcon = new ArrayBuffer(65536), index = new Int32Array(1);
        method(link,16,currentIcon,32768,index.buffer); // GetIconLocation
        if (matches && wideText(currentIcon) === icon && index[0] === 0) return;
      }
      if (!pinned) {
        method(link, 20, wide(executable)); // SetPath
        method(link, 11, wide(argumentsText)); // SetArguments
      }
      method(link, 17, wide(icon), 0); // SetIconLocation
      const props = interfaceOf(link, propertyStore);
      try { setString(props, 5, id); method(props, 7); } finally { method(props, 2); }
      method(file, 6, wide(path), 1); // IPersistFile.Save
      Native.library('shell32.dll').void.SHChangeNotify(0x2000, 5, wide(path), null); // UPDATEITEM, PATHW
    } finally { method(file, 2); }
  } finally { method(link, 2); }
}

function registerShortcut(metadata, directory, bytes) {
  const storage = new Storage(), roaming = storage.environment('APPDATA');
  const [program, ...args] = applicationCommand();
  const executable = program.replaceAll('/', '\\');
  const digest = directory.files[directory.icon].sha256;
  const icon = (storage.userDirectory() + '/icons/' + metadata.identifier + '-' + digest + '.ico').replaceAll('/', '\\');
  if (storage.kernel.u32.GetFileAttributesW(wide(icon)) === 0xffffffff) {
    // The ICO directory points directly at the bundled PNG. Windows supports
    // PNG-compressed icons. Width/height zero represent a 256-pixel icon.
    const source = new DataView(bytes), width = source.getUint32(16), height = source.getUint32(20);
    if (!width || !height || width > 256 || height > 256) throw Error('Taskbar PNG dimensions must be 1–256');
    const ico = new Uint8Array(22 + bytes.byteLength), fields = new DataView(ico.buffer);
    fields.setUint16(2,1,true); fields.setUint16(4,1,true);
    ico[6] = width & 255; ico[7] = height & 255;
    fields.setUint16(10,1,true); fields.setUint16(12,32,true);
    fields.setUint32(14,bytes.byteLength,true); fields.setUint32(18,22,true);
    ico.set(new Uint8Array(bytes),22); storage.write(icon,ico.buffer);
  }
  const registration = {id:metadata.identifier, title:metadata.title, executable,
    argumentsText:args.map(quoteArgument).join(' '), command:[executable,...args].map(quoteArgument).join(' '), icon};
  const start = roaming + '\\Microsoft\\Windows\\Start Menu\\Programs\\Thing Control';
  const pinned = roaming + '\\Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar';
  if (/[\\/:*?"<>|]/.test(metadata.title)) throw Error('Invalid Start shortcut title');
  storage.mkdir(start);
  saveShortcut(start + '\\' + metadata.title + '.lnk', false, registration);
  if (storage.kernel.u32.GetFileAttributesW(wide(pinned)) !== 0xffffffff) {
    for (const name of new WindowProcess().list(pinned)) {
      if (!name.toLowerCase().endsWith('.lnk')) continue;
      try { saveShortcut(pinned + '\\' + name, true, registration); }
      catch (error) { console.error('Reading pinned shortcut:', String(error)); }
    }
  }
  return registration;
}
export function setTaskbarIcon(window, app, bytes) {
  if (!nicotine.packaged || app?.sessionMode || currentPackage()) return;
  const directory = File.directory();
  const metadata = directory.components[directory.entry.replace(/[^/]+$/, 'resource.json')];
  if (!metadata?.title || !/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)+$/.test(metadata.identifier || '')) return;
  if (app?.identifier && app.identifier !== metadata.identifier) return;
  const ole = Native.library('ole32.dll'), init = ole.CoInitializeEx(null, 2);
  if ((init >>> 0) !== 0x80010106) check(init, 'Initialize shell COM');
  try {
    registered ??= registerShortcut(metadata, directory, bytes);
    const {id, title, command, icon} = registered;
    const out = new ArrayBuffer(8);
    check(Native.library('shell32.dll').SHGetPropertyStoreForWindow(window, propertyStore, out), 'Get taskbar window properties');
    const props = outputPointer(out);
    try {
      setString(props,2,command); setString(props,3,icon + ',0'); setString(props,4,title);
      setString(props,5,id); method(props,7);
    } finally { method(props,2); }
  } finally { if (init >= 0) ole.void.CoUninitialize(); }
}
