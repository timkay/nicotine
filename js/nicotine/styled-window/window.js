import { File } from '../file.js';

const edges = ['n', 's', 'w', 'e', 'nw', 'ne', 'sw', 'se'];

// The app draws its chrome; these messages describe regions, never app actions.
export class StyledWindow {
  constructor(app) { this.app = app; this.regions = []; }
  document(html) {
    if (html === null) return null;
    const nativeEdges = this.app.nativeResizeEdges ? 'window.nicotineNativeResizeEdges = true;\n' : '';
    const script = '<script>' + nativeEdges + File.fromModule(import.meta, './page.js').text() + '</script>';
    // An overlay keeps the outline visible above app content without changing
    // layout, hit testing, or the native resize regions.
    const border = nicotine.platform === 'linux'
      ? '<div aria-hidden="true" data-nicotine-window-border style="position:fixed;inset:0;box-sizing:border-box;border:1px solid var(--theme-border);pointer-events:none;z-index:2147483647"></div>'
      : '';
    return html.replace(/<\/body\s*>/i, () => script + border + '</body>');
  }
  hit(x, y, width, height) {
    if (this.app.dockGuest?.host) return;
    // CSS pixels can differ from native points because of font DPI or page zoom.
    if (this.viewport && width > 0 && height > 0) {
      x *= this.viewport.width / width;
      y *= this.viewport.height / height;
    }
    return this.regions.find(region => x >= region.x && y >= region.y &&
      x < region.x + region.width && y < region.y + region.height)?.kind;
  }
  receive(text) {
    if (!text.startsWith('nicotine-window:')) return false;
    if (text.length > 32768) throw Error('Window region message is too large');
    const message = JSON.parse(text.slice(16));
    if (message.regions) {
      if (!Array.isArray(message.regions) || message.regions.length > 128) throw Error('Too many window regions');
      for (const region of message.regions) {
        if (!['client', 'drag', ...edges.map(edge => 'resize-' + edge)].includes(region.kind) ||
            !['x', 'y', 'width', 'height'].every(key => Number.isFinite(region[key]) && Math.abs(region[key]) <= 100000) ||
            region.width < 0 || region.height < 0) throw Error('Invalid window region');
      }
      if (message.viewport && ![message.viewport.width, message.viewport.height].every(
        value => Number.isFinite(value) && value > 0 && value <= 100000)) throw Error('Invalid window viewport');
      this.viewport = message.viewport;
      this.regions = message.regions;
    } else if (this.app.dockGuest?.host) {
      // The host owns window gestures until the guest is ejected.
      return true;
    } else if (message.action === 'drag') {
      if (![message.x, message.y].every(value => Number.isFinite(value) && Math.abs(value) <= 100000)) throw Error('Invalid drag position');
      this.app.beginDrag(message.x, message.y);
    } else if (message.action === 'begin-resize') {
      if (!edges.includes(message.edge)) throw Error('Invalid resize edge');
      this.app.beginResize?.(message.edge);
    } else if (message.action === 'resize') {
      if (![message.width, message.height].every(value => Number.isInteger(value) && value > 0 && value <= 8192)) throw Error('Invalid window size');
      const [width, height] = this.app.minimumWindowSize || [320, 240];
      this.app.resizeWindow(Math.max(width, message.width), Math.max(height, message.height));
    } else throw Error('Unknown window gesture');
    return true;
  }
}
