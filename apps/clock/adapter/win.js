import { Win32Adapter } from '../../../js/nicotine/adapter-windows.js';

export class Adapter extends Win32Adapter {
  preferences = {"windowClass":"NicotineAnalogClock","registry":"Software\\TimKay\\NicotineClock"};
  startupSupported = true;
}
