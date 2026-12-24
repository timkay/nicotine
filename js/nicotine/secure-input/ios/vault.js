// One device-bound Keychain item. User presence is enforced by Keychain itself.
// Reuse the authorized LAContext only for the current foreground session.
export class IOSVault {
  constructor(ui, service, reason) {
    this.service = service;
    this.reason = reason;
    this.ui = ui;
    this.security = ui.framework('Security');
    ui.framework('LocalAuthentication');
  }
  dictionary(values) {
    const ui = this.ui;
    const dict = ui.object(ui.klass('NSMutableDictionary').ptr.dictionary());
    for (const [key, value] of Object.entries(values))
      dict.void['setObject:forKey:'](value, ui.constant(key));
    return dict.handle;
  }
  query(extra = {}) {
    return this.dictionary({kSecClass:this.ui.constant('kSecClassGenericPassword'),
      kSecAttrService:this.ui.string(this.service), kSecAttrAccount:this.ui.string('accounts'),
      kSecUseAuthenticationContext:this.context.handle, ...extra});
  }
  data(accounts) {
    return this.ui.object(this.ui.string(JSON.stringify(accounts))).ptr['dataUsingEncoding:'](4n);
  }
  unlock() {
    const ui = this.ui;
    this.lock();
    this.context = ui.object(ui.klass('LAContext').ptr.new());
    this.context.void['setLocalizedReason:'](ui.string(this.reason));
    const output = new BigUint64Array(1);
    const read = () => this.security.SecItemCopyMatching(this.query({kSecReturnData:ui.constant('kCFBooleanTrue')}), output.buffer);
    try {
      let status = read();
      if (status === -25300) {
        const access = this.security.ptr.SecAccessControlCreateWithFlags(null,
          ui.constant('kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly'), 1n, null);
        if (Native.isNull(access)) throw Error('Cannot create a device-protected vault.');
        try {
          status = this.security.SecItemAdd(this.query({kSecAttrAccessControl:access, kSecValueData:this.data([])}), null);
        } finally { ui.object(access).void.release(); }
        if (status === -25295 || status === -25308) throw Error('Set an iPhone passcode to unlock this vault.');
        if (status && status !== -25299) throw Error('Cannot create the Keychain vault (' + status + ').');
        status = read();
      }
      if (status) throw Error('Unlock with Face ID or your device passcode to view codes (' + status + ').');
      const data = ui.object(Native.pointer(output[0]));
      try {
        const text = ui.object(ui.klass('NSString').ptr.alloc()).ptr['initWithData:encoding:'](data.handle, 4n);
        if (Native.isNull(text)) throw Error('Cannot read the Keychain vault.');
        try { this.accounts = JSON.parse(ui.text(text)); }
        finally { ui.object(text).void.release(); }
        if (!Array.isArray(this.accounts)) throw Error('Invalid Keychain vault.');
      } finally { data.void.release(); }
    } catch (error) { this.lock(); throw error; }
  }
  save(accounts) {
    if (!this.accounts) throw Error('Unlock your codes first.');
    const status = this.security.SecItemUpdate(this.query(), this.dictionary({kSecValueData:this.data(accounts)}));
    if (status) throw Error('Keychain could not save the change (' + status + ').');
    this.accounts = accounts;
  }
  lock() {
    this.accounts = null;
    if (this.context) {
      this.context.void.invalidate();
      this.context.void.release();
      this.context = null;
    }
  }
}
