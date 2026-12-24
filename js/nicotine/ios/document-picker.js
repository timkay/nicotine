// Register one native delegate class per UIKit owner. Only open pickers need
// callback targets. Files creates a fresh DocumentPicker for each new folder.
const delegateClasses = new WeakMap();
function delegatesFor(ui) {
  if (delegateClasses.has(ui)) return delegateClasses.get(ui);
  ui.framework('UniformTypeIdentifiers');
  const active = new Map();
  const type = ui.subclass('NSObject', 'DocumentPicker', type => {
    ui.method(type, 'documentPicker:didPickDocumentsAtURLs:', 'void', [null, null], 'v@:@@',
      (self, _cmd, _picker, urls) => {
        const picker = active.get(Native.address(self));
        if (!picker) return;
        try {
          const list = ui.object(urls);
          const path = list.u64.count() ? picker.select(list.ptr['objectAtIndex:'](0n)) : null;
          picker.finish(null, path);
        } catch (error) { picker.finish(error); }
      });
    ui.method(type, 'documentPickerWasCancelled:', 'void', [null], 'v@:@',
      self => active.get(Native.address(self))?.finish(null, null));
  }, ['UIDocumentPickerDelegate']);
  const delegates = {type, active};
  delegateClasses.set(ui, delegates);
  return delegates;
}

// The picker grants access only to the user's selected file or directory.
// Keep the grant while the app uses the selection and persist Apple's bookmark,
// not an assumed permanent sandbox path.
export class DocumentPicker {
  constructor(adapter, app, bookmarkPath = app.directory + '/selection.bookmark') {
    this.adapter = adapter;
    this.ui = adapter.ui;
    this.app = app;
    this.bookmarkPath = bookmarkPath;
  }

  error(pointer, fallback) {
    return pointer && !Native.isNull(pointer)
      ? this.ui.text(this.ui.object(pointer).ptr.localizedDescription()) : fallback;
  }

  releaseSelection() {
    if (!this.url) return;
    if (this.scoped) this.url.void.stopAccessingSecurityScopedResource();
    this.url.void.release();
    this.url = null;
    this.scoped = false;
  }

  select(pointer, save = true) {
    const ui = this.ui, url = ui.object(pointer);
    const scoped = !!url.u8.startAccessingSecurityScopedResource();
    let path;
    try {
      path = ui.text(url.ptr.path());
      if (!path) throw Error('The selected document has no local file path');
      if (save) this.saveBookmark(url);
      url.ptr.retain();
    } catch (error) {
      if (scoped) url.void.stopAccessingSecurityScopedResource();
      throw error;
    }
    this.releaseSelection();
    this.url = url;
    this.scoped = scoped;
    return path;
  }

  saveBookmark(url) {
    const error = new BigUint64Array(1);
    // Minimal bookmarks preserve iOS document-picker grants. The macOS
    // WithSecurityScope creation option is unavailable on iOS.
    const data = url.ptr['bookmarkDataWithOptions:includingResourceValuesForKeys:relativeToURL:error:'](
      512n, null, null, error.buffer);
    if (Native.isNull(data)) throw Error(this.error(Native.pointer(error[0]), 'Cannot remember selected document'));
    if (!this.ui.object(data).u8['writeToFile:atomically:'](this.ui.string(this.bookmarkPath), Native.u8(1)))
      throw Error('Cannot save the selected document bookmark');
  }

  restore() {
    const ui = this.ui;
    const data = ui.klass('NSData').ptr['dataWithContentsOfFile:'](ui.string(this.bookmarkPath));
    if (Native.isNull(data)) return '';
    const stale = new Uint8Array(1), error = new BigUint64Array(1);
    const url = ui.klass('NSURL').ptr['URLByResolvingBookmarkData:options:relativeToURL:bookmarkDataIsStale:error:'](
      data, 256n, null, stale.buffer, error.buffer);
    if (Native.isNull(url)) throw Error(this.error(Native.pointer(error[0]), 'Select the document again to restore access'));
    return this.select(url, !!stale[0]);
  }

  pick(folder) {
    if (this.pending) throw Error('A document picker is already open');
    const ui = this.ui;
    const delegates = delegatesFor(ui);
    const result = new Promise((resolve, reject) => { this.pending = {resolve, reject}; });
    try {
      const type = ui.klass('UTType').ptr['typeWithIdentifier:'](ui.string(folder ? 'public.folder' : 'public.item'));
      this.picker = ui.object(ui.object(ui.klass('UIDocumentPickerViewController').ptr.alloc()).ptr['initForOpeningContentTypes:asCopy:'](
        ui.array([type]), Native.u8(0)));
      this.delegate = ui.object(delegates.type.ptr.new());
      delegates.active.set(Native.address(this.delegate.handle), this);
      this.picker.void['setDelegate:'](this.delegate.handle);
      this.picker.void['setAllowsMultipleSelection:'](Native.u8(0));
      this.adapter.controller.void['presentViewController:animated:completion:'](this.picker.handle, Native.u8(1), null);
    } catch (error) { this.finish(error); }
    return result;
  }

  finish(error, path) {
    const pending = this.pending;
    this.pending = null;
    if (this.delegate) delegateClasses.get(this.ui)?.active.delete(Native.address(this.delegate.handle));
    this.picker?.void['setDelegate:'](null);
    this.picker?.void.release();
    this.delegate?.void.release();
    this.picker = this.delegate = null;
    if (error) pending?.reject(error);
    else pending?.resolve(path);
  }

  read(path, callback) {
    if (!this.url) throw Error('Choose a document to grant access');
    const ui = this.ui, coordinator = ui.object(ui.klass('NSFileCoordinator').ptr.new());
    const error = new BigUint64Array(1);
    let result, failure, called = false;
    const accessor = ui.block('void', [null], coordinatedURL => {
      try {
        called = true;
        const original = ui.text(this.url.ptr.path());
        const coordinated = ui.text(ui.object(coordinatedURL).ptr.path());
        if (path !== original && !path.startsWith(original + '/')) throw Error('File is outside the selected document');
        result = callback(coordinated + path.slice(original.length));
      } catch (error) { failure = error; }
    });
    try {
      coordinator.void['coordinateReadingItemAtURL:options:error:byAccessor:'](this.url.handle, 0n, error.buffer, accessor.handle);
      if (failure) throw failure;
      if (!called) throw Error(this.error(Native.pointer(error[0]), 'Cannot coordinate document access'));
      return result;
    } finally { ui.releaseBlock(accessor); coordinator.void.release(); }
  }

  close() { this.finish(null, null); this.releaseSelection(); }
}
