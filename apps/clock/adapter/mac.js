import { MacAdapter } from '../../../js/nicotine/adapter-macos.js';

export class Adapter extends MacAdapter {
  preferences = {"suite":"com.timkay.nicotine.clock","windowClass":"NicotineAnalogWindow","viewClass":"NicotineAnalogView"};
  startupSupported = true;
}
