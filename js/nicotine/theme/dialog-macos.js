// NSAlert's titled panel is independent of the owner, so small apps stay visible.
export function showThemeDialog(cocoa, settings, select, edit) {
  const {objcClass, string, rectangle} = cocoa;
  const objc = Native.library('/usr/lib/libobjc.A.dylib');
  const alert = Native.objc(Native.objc(objcClass('NSAlert').ptr.alloc()).ptr.init());
  const choice = Native.objc(Native.objc(objcClass('NSPopUpButton').ptr.alloc()).ptr['initWithFrame:pullsDown:'](
    rectangle(0.0, 0.0, 300.0, 28.0), Native.u8(0)));
  let failure;
  const changed = Native.callback.void(null, null, null, () => {
    try { select(settings.choices[Number(choice.i64.indexOfSelectedItem())].value); }
    catch (error) { failure = error; }
  });
  const targetClass = objc.ptr.objc_allocateClassPair(objc.ptr.objc_getClass('NSObject'),
    'NicotineThemeTarget' + Date.now(), 0n);
  if (Native.isNull(targetClass)) throw Error('Cannot create Theme target');
  const action = objc.ptr.sel_registerName('themeChanged:');
  if (!objc.u8.class_addMethod(targetClass, action, changed, 'v@:@')) throw Error('Cannot install Theme action');
  objc.void.objc_registerClassPair(targetClass);
  const target = Native.objc(Native.objc(Native.objc(targetClass).ptr.alloc()).ptr.init());
  try {
    alert.void['setMessageText:'](string('Theme'));
    alert.void['setInformativeText:'](string('Default follows Themes in Settings'));
    alert.ptr['addButtonWithTitle:'](string('Close'));
    alert.ptr['addButtonWithTitle:'](string('Edit themes…'));
    for (const item of settings.choices) choice.void['addItemWithTitle:'](string(item.label));
    choice.void['selectItemAtIndex:'](BigInt(settings.choices.findIndex(item => item.value === settings.choice)));
    choice.void['setTarget:'](target.handle);
    choice.void['setAction:'](action);
    alert.void['setAccessoryView:'](choice.handle);
    const panel = Native.objc(alert.ptr.window());
    panel.void['setMovableByWindowBackground:'](Native.u8(1));
    while (alert.i64.runModal() === 1001n) edit();
    if (failure) throw failure;
  } finally { choice.void.release(); target.void.release(); alert.void.release(); }
}
