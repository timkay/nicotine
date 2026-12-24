// Mobile app launch, updates and window placement belong to iOS.
export class Adapter {
  constructor() { throw Error('iOS manages app processes and installed application updates.'); }
}
export class WindowProcess {
  constructor() { throw Error('iOS manages application windows.'); }
}
