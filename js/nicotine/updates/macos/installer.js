import { File } from '../../file.js';
import { sha256 } from '../../hash.js';
import { MAX_FULL_APP } from '../policy.js';
import { Storage } from '../../storage.js';

// The public Developer ID team is the authority for website PKG releases.
// Installer verifies the package again when the user opens it.
const publisherTeam = 'N7W6F924QG';
const objc = Native.library('/usr/lib/libobjc.A.dylib');
const cls = name => Native.objc(objc.ptr.objc_getClass(name));
const text = value => cls('NSString').ptr['stringWithUTF8String:'](value);

// Receipt absence alone does not prove website installation: Apple documents
// that Store receipts can be missing. Only our Developer ID signed app can
// take the direct PKG path; unknown or invalid signatures fail closed.
export function hasDeveloperSignature(path) {
  const security = Native.library('/System/Library/Frameworks/Security.framework/Security');
  const core = Native.library('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
  const code = new BigUint64Array(1), requirement = new BigUint64Array(1);
  const rule = 'anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and ' +
    'certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "' + publisherTeam + '"';
  try {
    const url = cls('NSURL').ptr['fileURLWithPath:'](text(path));
    if (Native.isNull(url) || security.SecStaticCodeCreateWithPath(url, 0, code.buffer) !== 0) return false;
    if (security.SecRequirementCreateWithString(text(rule), 0, requirement.buffer) !== 0) return false;
    return security.SecStaticCodeCheckValidity(Native.pointer(code[0]), 0, Native.pointer(requirement[0])) === 0;
  } catch (_) { return false; }
  finally {
    if (requirement[0]) core.void.CFRelease(Native.pointer(requirement[0]));
    if (code[0]) core.void.CFRelease(Native.pointer(code[0]));
  }
}

export function isDirectInstallation(executable = nicotine.executable) {
  const root = executable.replace(/\/Contents\/MacOS\/[^/]+$/, '');
  const home = new Storage().environment('HOME');
  const prefix = home && home.replace(/\/$/, '') + '/Applications/';
  // Our PKGs install in the current user's Applications directory and are
  // deliberately non-relocatable. A copy elsewhere would remain unchanged.
  return !!prefix && root.startsWith(prefix) && /^[^/]+\.app$/.test(root.slice(prefix.length)) &&
    root !== executable && hasDeveloperSignature(root);
}

export function installedAppName() {
  return nicotine.executable.replace(/\/Contents\/MacOS\/[^/]+$/, '').split('/').pop();
}

// App Store packages must be updated by the Store, not a Developer ID PKG.
export function isStoreInstallation() {
  const root = nicotine.executable.replace(/\/Contents\/MacOS\/[^/]+$/, '');
  if (root === nicotine.executable) return false;
  try { File.open(root + '/Contents/_MASReceipt/receipt').bytes(1048576); return true; }
  catch (_) { return false; }
}

function checkSignature(path) {
  const task = Native.objc(cls('NSTask').ptr.new());
  const args = Native.objc(cls('NSMutableArray').ptr.new());
  const pipe = cls('NSPipe').ptr.pipe();
  try {
    task.void['setLaunchPath:'](text('/usr/sbin/pkgutil'));
    args.void['addObject:'](text('--check-signature'));
    args.void['addObject:'](text(path));
    task.void['setArguments:'](args.ptr.self());
    task.void['setStandardOutput:'](pipe);
    task.void['setStandardError:'](pipe);
    if (!task.u8['launchAndReturnError:'](null)) throw Error('Cannot verify the macOS installer');
    const handle = Native.objc(pipe).ptr.fileHandleForReading();
    const data = Native.objc(handle).ptr.readDataToEndOfFile();
    task.void.waitUntilExit();
    const output = Native.objc(cls('NSString').ptr.alloc()).ptr['initWithData:encoding:'](data, 4n);
    if (Native.isNull(output)) throw Error('Invalid macOS package verification output');
    const value = Native.objc(output).str.UTF8String() || '';
    Native.objc(output).void.release();
    const signer = value.split(/\r?\n/).find(line => /^\s*1\.\s+Developer ID Installer:/.test(line));
    if (task.terminationStatus() !== 0 || !signer || !signer.trimEnd().endsWith('(' + publisherTeam + ')'))
      throw Error('macOS installer signature or publisher does not match');
  } finally { task.void.release(); args.void.release(); }
}

export class FullAppStore {
  constructor(store) { this.store = store; }
  path(release) {
    if (release?.kind !== 'pkg' || release.installApp !== installedAppName() ||
        !/^[a-f0-9]{64}$/.test(release.sha256))
      throw Error('Invalid macOS package update');
    return this.store.root + '/pkg/' + release.sha256 + '.pkg';
  }
  install(release, bytes) {
    if (bytes.byteLength !== release.bytes || sha256(bytes) !== release.sha256)
      throw Error('macOS package download checksum or size mismatch');
    const path = this.path(release);
    this.store.storage.write(path, bytes);
    checkSignature(path);
    this.store.write('pkg-verified-' + release.sha256, release);
  }
  verify(release) {
    try {
      const bytes = File.open(this.path(release)).bytes(MAX_FULL_APP);
      return bytes.byteLength === release.bytes && sha256(bytes) === release.sha256 &&
        JSON.stringify(this.store.read('pkg-verified-' + release.sha256)) === JSON.stringify(release);
    } catch (_) { return false; }
  }
}

export function openInstaller(store, release) {
  const cached = new FullAppStore(store);
  if (!cached.verify(release)) throw Error('The downloaded macOS installer is no longer valid');
  const url = cls('NSURL').ptr['fileURLWithPath:'](text(cached.path(release)));
  if (!Native.objc(cls('NSWorkspace').ptr.sharedWorkspace()).u8['openURL:'](url))
    throw Error('Cannot open the macOS installer');
}
