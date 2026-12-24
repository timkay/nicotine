import {loadMacFramework} from '../framework-macos.js';
import {File} from '../file.js';

const controlClasses = new Map();
const activePanels = new Map();
const sharedEditMenus = new Map();

function settingsClass(objc, base, name) {
  if (controlClasses.has(name)) return controlClasses.get(name);
  const type = objc.ptr.objc_allocateClassPair(objc.ptr.objc_getClass(base), 'NicotineSettings' + name, 0n);
  if (Native.isNull(type)) throw Error('Cannot create Settings control: ' + name);
  function method(selector, result, parameters, encoding, handler) {
    const callback = Native.callback.returns(result)(null, null, ...parameters, handler);
    if (!objc.u8.class_addMethod(type, objc.ptr.sel_registerName(selector), callback, encoding))
      throw Error('Cannot install Settings action: ' + selector);
  }
  try {
    if (name === 'Target') {
      for (const selector of ['settingsAction:', 'controlTextDidBeginEditing:', 'controlTextDidEndEditing:',
        'settingsTick:', 'windowWillClose:']) {
        method(selector, 'void', [null], 'v@:@', (self, _cmd, sender) =>
          activePanels.get(Native.address(self))?.[selector](sender));
      }
    } else {
      method('acceptsFirstMouse:', 'u8', [null], 'B@:@', () => true);
      if (name === 'Rows') method('isFlipped', 'u8', [], 'B@:', () => true);
    }
  } catch (error) {
    objc.void.objc_disposeClassPair(type);
    throw error;
  }
  objc.void.objc_registerClassPair(type);
  const registered = Native.objc(type);
  controlClasses.set(name, registered);
  return registered;
}

// Native companion UI. All preference changes and process validation live in
// NativeSettingsModel; this adapter owns only AppKit controls and their loop.
export function run(model, parentWindow = null) {
  loadMacFramework('AppKit', 'NSApplication');
  const objc = Native.library('/usr/lib/libobjc.A.dylib');
  const cls = name => Native.objc(objc.ptr.objc_getClass(name));
  const object = pointer => Native.objc(pointer);
  const string = value => cls('NSString').ptr['stringWithUTF8String:'](String(value));
  const selector = name => objc.ptr.sel_registerName(name);
  const rectType = [['f64', 'f64'], ['f64', 'f64']];
  const rect = (x, y, width, height) => Native.struct(rectType, new Float64Array([x, y, width, height]).buffer);
  const retained = [];
  let rowControls = [];
  const application = object(cls('NSApplication').ptr.sharedApplication());
  const parent = parentWindow ? object(parentWindow) : null;
  let handedOff = false, disposed = false;
  let releaseMenu;
  application['setActivationPolicy:'](0n);
  let target, panel, timer, document, search, status, scopeLabel, scopeApp, scopeAll, editing = false;
  const sections = model.sections;
  let previous = '', closed = false, rebuilding = false, records = [];
  const storage = model.settings.storage;
  const geometryPath = storage.userDirectory() + '/settings-window.json';
  const fieldClass = settingsClass(objc, 'NSTextField', 'Text');
  const searchClass = settingsClass(objc, 'NSSearchField', 'Search');
  const buttonClass = settingsClass(objc, 'NSButton', 'Button');
  const choiceClass = settingsClass(objc, 'NSPopUpButton', 'Choice');
  const viewClass = settingsClass(objc, 'NSView', 'Rows');
  function own(pointer) { const value = object(pointer); (rebuilding ? rowControls : retained).push(value); return value; }
  function field(parent, label, frame, editable = false) {
    const result = own(object(fieldClass.ptr.alloc()).ptr['initWithFrame:'](frame));
    result.void['setStringValue:'](string(label));
    result.void['setEditable:'](editable);
    result.void['setSelectable:'](true);
    result.void['setBordered:'](editable);
    result.void['setDrawsBackground:'](editable);
    result.void['setFont:'](cls('NSFont').ptr['systemFontOfSize:'](13.0));
    parent.void['addSubview:'](result.ptr.self());
    return result;
  }
  function wire(control, tag, action = 'settingsAction:') {
    control.void['setTag:'](BigInt(tag));
    control.void['setTarget:'](target.ptr.self());
    control.void['setAction:'](selector(action));
  }
  function button(parent, title, frame, tag, checkbox = false) {
    const result = own(object(buttonClass.ptr.alloc()).ptr['initWithFrame:'](frame));
    result.void['setTitle:'](string(title));
    if (checkbox) result.void['setButtonType:'](3n);
    else result.void['setBezelStyle:'](1n);
    wire(result, tag);
    parent.void['addSubview:'](result.ptr.self());
    return result;
  }
  function saveGeometry() {
    try {
      const frame = Array.from(new Float64Array(panel.frame.returns(rectType)()));
      storage.writeText(geometryPath, JSON.stringify(frame));
    } catch (_) { /* Closing remains available if settings storage is unwritable. */ }
  }
  function close() {
    if (closed) return;
    panel.void['makeFirstResponder:'](null);
    saveGeometry();
    closed = true;
    if (!parent) application.void.stopModal();
    panel.void['orderOut:'](null);
  }
  function act(sender) {
    if (rebuilding || closed) return;
    const control = object(sender), tag = Number(control.i64.tag());
    if (tag === -1) { close(); return; }
    if (tag === -2) model.act('search', object(control.ptr.stringValue()).str.UTF8String());
    else if (tag === -3 || tag === -4) model.act('scope', tag === -3 ? 'app' : 'all');
    else if (tag <= -10 && tag > -10 - sections.length) {
      model.act('section', sections[-10 - tag].id);
      previous = ''; // Clicking the selected toggle keeps that section selected.
    }
    else {
      const row = records[tag];
      if (!row) return;
      if (row.id === 'quit-all') {
        const confirmation = model.confirmation();
        const alert = object(cls('NSAlert').ptr.new());
        try {
          alert.void['setMessageText:'](string(confirmation.title));
          alert.void['setInformativeText:'](string(confirmation.text));
          alert.ptr['addButtonWithTitle:'](string(confirmation.button));
          alert.ptr['addButtonWithTitle:'](string('Cancel'));
          if (alert.i64.runModal() === 1000n) model.act(confirmation.action, confirmation.keys);
        } finally { alert.void.release(); }
      } else if (row.type === 'choice') model.act(row.id, row.options[Number(control.i64.indexOfSelectedItem())]?.value);
      else if (row.type === 'check') model.act(row.id, row.mixed || control.i64.state() !== 0n);
      else if (row.type === 'text') model.act(row.id, object(control.ptr.stringValue()).str.UTF8String());
      else model.act(row.id);
    }
    editing = false;
    refresh();
  }
  function refresh() {
    if (closed || editing) return;
    const state = model.snapshot(), signature = JSON.stringify(state);
    if (signature === previous) return;
    previous = signature;
    rebuilding = true;
    try {
      search.void['setStringValue:'](string(state.query));
      scopeLabel.void['setTextColor:'](state.scope?.enabled === true
        ? cls('NSColor').ptr.labelColor() : cls('NSColor').ptr.disabledControlTextColor());
      scopeApp.void['setEnabled:'](state.scope?.appEnabled === true);
      scopeAll.void['setEnabled:'](state.scope?.allEnabled === true);
      scopeApp.void['setState:'](state.scope?.value === 'app' ? 1n : 0n);
      scopeAll.void['setState:'](state.scope?.value === 'all' ? 1n : 0n);
      for (const section of sections) {
        const selected = section.id === state.section && !state.query;
        section.button.void['setState:'](selected ? 1n : 0n);
        section.button.void['setFont:'](selected
          ? cls('NSFont').ptr['boldSystemFontOfSize:'](13.0)
          : cls('NSFont').ptr['systemFontOfSize:'](13.0));
      }
      status.void['setStringValue:'](string(state.error || state.notice || ''));
      status.void['setTextColor:'](state.error ? cls('NSColor').ptr.systemRedColor() : cls('NSColor').ptr.secondaryLabelColor());
      const children = object(document.ptr.subviews());
      for (let index = children.u64.count(); index > 0n; index--)
        object(children.ptr['objectAtIndex:'](index - 1n)).void.removeFromSuperview();
      for (const control of rowControls) control.void.release();
      rowControls = [];
      records = state.rows;
      let y = 12.0;
      for (let index = 0; index < records.length; index++) {
        const row = records[index];
        let control;
        if (row.type === 'separator') {
          const line = own(object(cls('NSBox').ptr.alloc()).ptr['initWithFrame:'](rect(10.0, y, 600.0, 1.0)));
          line.void['setBoxType:'](2n);
          document.void['addSubview:'](line.ptr.self());
          y += 9.0; continue;
        }
        if (row.type === 'label') {
          const height = row.label.length > 80 ? 58.0 : 30.0;
          field(document, row.label, rect(10.0, y, 600.0, height));
          y += height + 6.0;
          continue;
        }
        if (row.type === 'text' || row.type === 'choice') {
          field(document, row.label, rect(10.0, y + 4.0, 185.0, 25.0));
          if (row.type === 'text') {
            control = field(document, row.value || '', rect(200.0, y, 410.0, 28.0), true);
            control.void['setDelegate:'](target.ptr.self());
          } else {
            control = own(object(choiceClass.ptr.alloc()).ptr['initWithFrame:pullsDown:'](rect(200.0, y, 410.0, 28.0), false));
            for (const option of row.options) control.void['addItemWithTitle:'](string(option.label));
            control.void['selectItemAtIndex:'](BigInt(row.options.findIndex(option => option.value === row.value)));
            document.void['addSubview:'](control.ptr.self());
          }
          wire(control, index);
        } else {
          control = button(document, row.label, rect(10.0, y, 600.0, 30.0), index, row.type === 'check');
          if (row.type === 'check') {
            control.void['setAllowsMixedState:'](!!row.mixed);
            control.void['setState:'](row.mixed ? -1n : row.value ? 1n : 0n);
          }
          if (row.id === 'restore') {
            control.void['setContentTintColor:'](cls('NSColor').ptr['colorWithSRGBRed:green:blue:alpha:'](179.0 / 255.0, 74.0 / 255.0, 74.0 / 255.0, 1.0));
            control.void['setBezelColor:'](cls('NSColor').ptr.whiteColor());
          }
        }
        control.void['setEnabled:'](row.enabled !== false);
        control.void['setAccessibilityLabel:'](string(row.label));
        y += 40.0;
      }
      document.void['setFrame:'](rect(0.0, 0.0, 630.0, Math.max(480.0, y)));
    } finally { rebuilding = false; }
  }
  try {
    target = object(settingsClass(objc, 'NSObject', 'Target').ptr.new());
    activePanels.set(Native.address(target.ptr.self()), {
      'settingsAction:':act,
      'controlTextDidBeginEditing:':() => { editing = true; },
      'controlTextDidEndEditing:':notification => {
        editing = false;
        act(object(notification).ptr.object());
      },
      'settingsTick:':refresh,
      'windowWillClose:':close,
    });
    panel = object(object(cls('NSPanel').ptr.alloc()).ptr['initWithContentRect:styleMask:backing:defer:'](rect(0.0, 0.0, 880.0, 650.0), 3n, 2n, false));
    panel.void['setTitle:'](string(model.title));
    panel.void['setReleasedWhenClosed:'](false);
    panel.void['setHidesOnDeactivate:'](false);
    panel.void['setDelegate:'](target.ptr.self());
    panel.void['setMovableByWindowBackground:'](true);
    const content = object(panel.ptr.contentView());
    search = own(object(searchClass.ptr.alloc()).ptr['initWithFrame:'](rect(20.0, 604.0, 200.0, 28.0)));
    search.void['setPlaceholderString:'](string('Search settings'));
    search.void['setSendsSearchStringImmediately:'](true);
    wire(search, -2);
    content.void['addSubview:'](search.ptr.self());
    const appWidth = Math.min(180.0, Math.max(70.0, (model.owner?.title || 'This app').length * 7.0 + 24.0));
    const scopeX = (880.0 - (58.0 + appWidth + 85.0)) / 2.0;
    scopeLabel = field(content, 'Apply to', rect(scopeX, 607.0, 54.0, 22.0));
    scopeApp = button(content, model.owner?.title || 'This app', rect(scopeX + 58.0, 602.0, appWidth, 30.0), -3);
    scopeAll = button(content, 'All apps', rect(scopeX + 58.0 + appWidth, 602.0, 85.0, 30.0), -4);
    scopeApp.void['setButtonType:'](4n);
    scopeAll.void['setButtonType:'](4n);
    // Persistent native navigation stays separate from the scrolling settings.
    for (let index = 0; index < sections.length; index++) {
      const section = sections[index];
      section.button = button(content, section.title,
        rect(20.0, 553.0 - index * 44.0, 174.0, 34.0), -10 - index);
      section.button.void['setButtonType:'](2n);
      section.button.void['setAlignment:'](0n);
      section.button.void['setAccessibilityLabel:'](string(section.title));
    }
    const scroll = own(object(cls('NSScrollView').ptr.alloc()).ptr['initWithFrame:'](rect(220.0, 86.0, 640.0, 500.0)));
    scroll.void['setHasVerticalScroller:'](true);
    scroll.void['setHasHorizontalScroller:'](false);
    scroll.void['setAutohidesScrollers:'](true);
    document = own(object(viewClass.ptr.alloc()).ptr['initWithFrame:'](rect(0.0, 0.0, 630.0, 500.0)));
    scroll.void['setDocumentView:'](document.ptr.self());
    content.void['addSubview:'](scroll.ptr.self());
    status = field(content, '', rect(220.0, 43.0, 520.0, 35.0));
    const done = button(content, 'Close', rect(750.0, 18.0, 110.0, 32.0), -1);
    done.void['setKeyEquivalent:'](string('\x1b'));
    installMenu();
    panel.void.center();
    try {
      const saved = JSON.parse(File.open(geometryPath).text());
      if (Array.isArray(saved) && saved.length === 4 && saved.every(Number.isFinite))
        panel.void['setFrameOrigin:'](Native.struct(['f64', 'f64'], new Float64Array(saved.slice(0, 2)).buffer));
    } catch (_) { /* First launch uses a centered window. */ }
    refresh();
    timer = object(cls('NSTimer').ptr['timerWithTimeInterval:target:selector:userInfo:repeats:'](1.0, target.ptr.self(), selector('settingsTick:'), null, true));
    timer.ptr.retain();
    object(cls('NSRunLoop').ptr.mainRunLoop()).void['addTimer:forMode:'](timer.ptr.self(), string(parent ? 'kCFRunLoopDefaultMode' : 'NSModalPanelRunLoopMode'));
    if (parent) parent.void['addChildWindow:ordered:'](panel.ptr.self(), 1n);
    panel.void['makeKeyAndOrderFront:'](null);
    application.void['activateIgnoringOtherApps:'](true);
    if (parent) {
      handedOff = true;
      return {
        get closed() { return closed; },
        get window() { return disposed ? null : panel.ptr.self(); },
        show(section) { model.act('section', section); refresh(); panel.void['makeKeyAndOrderFront:'](null); },
        poll() { if (closed) dispose(); },
        close() { if (!closed) close(); dispose(); },
      };
    }
    application.i64['runModalForWindow:'](panel.ptr.self());
  } finally { if (!handedOff) dispose(); }

  function installMenu() {
    const current = application.ptr.mainMenu();
    const hasMenu = !Native.isNull(current);
    if (parent && hasMenu) {
      const shared = sharedEditMenus.get(Native.address(current));
      if (shared) {
        shared.users++;
        releaseMenu = shared.release;
        return;
      }
      if (!Native.isNull(object(current).ptr['itemWithTitle:'](string('Edit')))) return;
    }
    const menu = own(cls('NSMenu').ptr.new()), item = own(cls('NSMenuItem').ptr.new()), submenu = own(cls('NSMenu').ptr.new());
    const quit = own(object(cls('NSMenuItem').ptr.alloc()).ptr['initWithTitle:action:keyEquivalent:'](string('Quit Settings'), selector('settingsAction:'), string('q')));
    quit.void['setTarget:'](target.ptr.self()); quit.void['setTag:'](-1n);
    submenu.void['addItem:'](quit.ptr.self()); item.void['setSubmenu:'](submenu.ptr.self()); menu.void['addItem:'](item.ptr.self());
    const editMenu = own(object(cls('NSMenu').ptr.alloc()).ptr['initWithTitle:'](string('Edit')));
    for (const [title, action, key] of [
      ['Undo', 'undo:', 'z'], ['Redo', 'redo:', 'Z'], ['Cut', 'cut:', 'x'],
      ['Copy', 'copy:', 'c'], ['Paste', 'paste:', 'v'], ['Select All', 'selectAll:', 'a'],
    ]) {
      const entry = own(object(cls('NSMenuItem').ptr.alloc()).ptr['initWithTitle:action:keyEquivalent:'](
        string(title), selector(action), string(key)));
      // A nil target routes editing commands to the active field editor.
      editMenu.void['addItem:'](entry.ptr.self());
    }
    const editItem = own(cls('NSMenuItem').ptr.new());
    editItem.void['setTitle:'](string('Edit'));
    editItem.void['setSubmenu:'](editMenu.ptr.self());
    menu.void['addItem:'](editItem.ptr.self());
    if (!parent) {
      const previous = hasMenu ? own(object(current).ptr.retain()) : null;
      application.void['setMainMenu:'](menu.ptr.self());
      releaseMenu = () => {
        if (Native.address(application.ptr.mainMenu()) === Native.address(menu.ptr.self()))
          application.void['setMainMenu:'](previous?.ptr.self() || null);
      };
      return;
    }
    // All child panels using this menu share one Edit item until the last closes.
    const hostMenu = hasMenu ? object(current) : menu;
    if (hasMenu) {
      menu.void['removeItem:'](editItem.ptr.self());
      hostMenu.void['addItem:'](editItem.ptr.self());
    } else {
      menu.void['removeItemAtIndex:'](0n);
      application.void['setMainMenu:'](menu.ptr.self());
    }
    hostMenu.ptr.retain();
    editItem.ptr.retain();
    const key = Native.address(hostMenu.ptr.self());
    const shared = {users:1, release() {
      if (--shared.users) return;
      sharedEditMenus.delete(key);
      if (hasMenu) hostMenu.void['removeItem:'](editItem.ptr.self());
      else if (Native.address(application.ptr.mainMenu()) === key) application.void['setMainMenu:'](null);
      editItem.void.release();
      hostMenu.void.release();
    }};
    sharedEditMenus.set(key, shared);
    releaseMenu = shared.release;
  }

  function dispose() {
    if (disposed) return;
    model.report?.close();
    disposed = true;
    closed = true;
    if (timer) { timer.void.invalidate(); timer.void.release(); }
    releaseMenu?.();
    if (panel) {
      if (parent) parent.void['removeChildWindow:'](panel.ptr.self());
      panel.void['setDelegate:'](null);
      panel.void['orderOut:'](null);
      panel.void.release();
    }
    for (const control of [...rowControls, ...retained]) control.void.release();
    if (target) {
      activePanels.delete(Native.address(target.ptr.self()));
      target.void.release();
    }
  }
}
