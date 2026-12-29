export function webAddress(url) {
  const objc = Native.library('/usr/lib/libobjc.A.dylib');
  const cls = name => Native.objc(objc.ptr.objc_getClass(name));
  const text = cls('NSString').ptr['stringWithUTF8String:'](url);
  const address = cls('NSURL').ptr['URLWithString:'](text);
  if (Native.isNull(address)) throw Error('Cannot form the web link');
  return {cls, address};
}
