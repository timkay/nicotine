import { BasicWindow } from '../../js/nicotine/basic-window.js';
import { Adapter } from './adapter/adapter.js';

// Application behavior; native windows, drawing backends and persistence live in the framework.
class Clock extends BasicWindow {
  get argumentDefinitions() { return {...super.argumentDefinitions, 'fixed-time': true}; }

  constructor(adapter) {
    super({adapter, id: 'clock', title: 'Clock'});
    this.monotonic = () => performance.now();
    Object.assign(this.state, {
      running: false,
      start: 0,
      split: null,
    });
    this.days = 'Sunday Monday Tuesday Wednesday Thursday Friday Saturday'.split(' ');
    this.months = 'January February March April May June July August September October November December'.split(' ');
    this.elapsed = () => ((this.monotonic() - this.state.start) / 1000).toFixed(3) + 's';
  }

  startOrSplit() {
    if (!this.state.running) {
      this.state.running = true;
      this.state.start = this.monotonic();
      this.state.split = null;
    } else this.state.split = this.elapsed();
  }

  reset() {
    this.state.running = false;
    this.state.split = null;
  }

  digital(date) {
    return `${String(date.getHours() % 12 || 12).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}:${String(date.getSeconds()).padStart(2, '0')} ${date.getHours() >= 12 ? 'PM' : 'AM'}`;
  }

  draw(context, surfaceWidth, surfaceHeight) {
    this.width = surfaceWidth;
    this.height = surfaceHeight;
    const size = Math.min(surfaceWidth, surfaceHeight),
      scale = size / 250.0;
    this.drawing.begin(context, surfaceWidth, surfaceHeight,
      (surfaceWidth - size) / 2.0, (surfaceHeight - size) / 2.0, scale);
    try {
      this.drawing.circle(125.0, 125.0, 123.5);
      this.drawing.clip();
      this.drawing.circle(125.0, 125.0, 122.0);
      this.drawing.gradient(95.0, 75.0, 125.0, 125.0, 162.5, 'fff4a3', 'f3cf3f');
      this.drawing.color('b9432d');
      this.drawing.stroke(3.0);
      for (let i = 0; i < 60; i++) {
        const a = (i * Math.PI) / 30 - Math.PI / 2,
          major = i % 5 === 0,
          outer = 113,
          inner = outer - (major ? 8.75 : 3.5);
        this.drawing.line(
          125.0 + Math.cos(a) * inner,
          125.0 + Math.sin(a) * inner,
          125.0 + Math.cos(a) * outer,
          125.0 + Math.sin(a) * outer,
          major ? 2.0 : 0.875,
          '5b3e1a',
          major ? 0.58 : 0.24,
        );
      }
      const date = this.options['fixed-time'] ? new Date(2026, 8, 17, 10, 9, 30) : new Date();
      for (const [fraction, length] of [
        [(date.getHours() + date.getMinutes() / 60) / 12, 0.375],
        [(date.getMinutes() + date.getSeconds() / 60) / 60, 0.72],
        [date.getSeconds() / 60, 0.9],
      ]) {
        const a = fraction * 2 * Math.PI - Math.PI / 2;
        this.drawing.line(
          125.0,
          125.0,
          125.0 + 125 * length * Math.cos(a),
          125.0 + 125 * length * Math.sin(a),
          4.2,
          'cc0000',
          0.53,
        );
      }
      this.drawing.text(this.days[date.getDay()], 125.0, 55.0, 20.0);
      this.drawing.text(
        `${this.months[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}`,
        125.0,
        75.0,
        15.7,
        '282318',
        false,
      );
      this.drawing.text(this.digital(date), 125.0, 113.0, 27.9);
      if (this.state.running) {
        this.drawing.text(this.state.split || this.elapsed(), 125.0, 160.0, 21.8);
        if (this.state.split) this.drawing.text(this.elapsed(), 125.0, 179.0, 14.6, '282318', false);
        this.drawing.line(120.0, 191.0, 130.0, 201.0, 2.0, '7a3d27');
        this.drawing.line(130.0, 191.0, 120.0, 201.0, 2.0, '7a3d27');
      }
      this.drawing.circle(45.0, 45.0, 11.0);
      this.drawing.color('ffffff', 0.8);
      this.drawing.fill();
      for (let y = 41.0; y <= 49; y += 4) this.drawing.line(40.0, y, 50.0, y, 1.2, '3d3525');
      this.drawUpdateDot(53.0, 37.0, 3.0);
      this.drawing.text(`v${this.version} · native`, 125.0, 232.0, 7.0, '6b6045', false);
      if (this.state.menu) {
        const rowHeight = this.updates ? 14.0 : 19.0;
        this.drawing.rectangle(36.0, 60.0, 178.0, 30.0 + this.clockMenuItems.length * rowHeight);
        this.drawing.color(this.theme.surface, 0.97);
        this.drawing.fill();
        this.drawing.text('CLOCK', 48.0, 76.0, 9.0, this.theme.muted, true, false);
        this.drawMenuRows(this.clockMenuItems, 48.0, 86.0, rowHeight, this.updates ? 10.0 : 12.0);
      }
      if (this.state.overlay) {
        this.drawing.circle(125.0, 125.0, 121.0);
        this.drawing.color(this.theme.surface, 0.94);
        this.drawing.fill();
        if (this.state.overlay === 'about') {
          this.drawing.text('Clock', 125.0, 93.0, 27.0, this.theme.text);
          this.drawing.text(`v${this.version} · Nicotine`, 125.0, 116.0, 12.0, this.theme.muted, false);
          this.drawing.text('Analog clock & stopwatch', 125.0, 145.0, 12.0, this.theme.text, false);
          this.drawing.text('clock.timkay.com', 125.0, 166.0, 12.0, this.theme.accent, false);
          this.drawAboutFooter(125.0, 189.0);
        } else {
          this.drawing.text(
            this.state.overlay === 'notify'
              ? 'Test notification'
              : this.state.overlay === 'topmost'
                ? 'Always on top'
                : 'Update available',
            125.0,
            112.0,
            20.0,
            this.theme.text,
          );
          if (this.state.notice) this.drawing.text(this.state.notice, 125.0, 150.0, 10.0, this.theme.muted, false);
          this.drawing.text('Click or press a key to dismiss', 125.0, 196.0, 10.0, this.theme.muted, false);
        }
      }
    } finally {
      this.drawing.end();
    }
  }

  get clockMenuItems() {
    return this.standardMenuItems([
      {id: 'notify', label: 'Test notification'}, {id: 'reset', label: 'Reset stopwatch'},
    ]);
  }

  click(x, y) {
    const size = Math.min(this.width, this.height);
    x = ((x - (this.width - size) / 2) * 250) / size;
    y = ((y - (this.height - size) / 2) * 250) / size;
    if (this.state.overlay) {
      if (this.clickPrivacyLink(x, y)) return;
      this.state.overlay = '';
      this.state.notice = '';
      return;
    }
    if (Math.hypot(x - 45, y - 45) <= 13) {
      this.state.menu = !this.state.menu;
      return;
    }
    if (this.state.menu) {
      const rowHeight = this.updates ? 14 : 19;
      const item = x >= 36 && x <= 214 && y >= 82 ? this.clockMenuItems[Math.floor((y - 82) / rowHeight)] : null;
      if (this.standardMenuAction(item)) return;
      if (item.id === 'notify') this.state.overlay = 'notify';
      if (item.id === 'reset') this.reset();
      return;
    }
    if (y > 222) {
      this.state.overlay = 'about';
      return;
    }
    if (this.state.running && x > 108 && x < 142 && y > 183 && y < 212) {
      this.reset();
      return;
    }
    this.startOrSplit();
  }

  key(code) {
    if (this.state.overlay) {
      this.state.overlay = '';
      this.state.notice = '';
      return;
    }
    if (code === 27) {
      this.state.menu = false;
      return;
    }
    if (code === 32 || code === 13) this.startOrSplit();
    if (code === 82 || code === 114) this.reset();
    if (code === 78 || code === 110) this.state.overlay = 'notify';
  }

  check(ok, message) {
    if (!ok) throw new Error('Clock self-test: ' + message);
  }

  tickDelay() {
    if (this.selfTest) return 33;
    const nextSecond = 1000 - (Date.now() % 1000);
    if (!this.state.running) return nextSecond;
    // Anchor animation to stopwatch start, so late frames don't shift its phase.
    const nextFrame = 33 - ((this.monotonic() - this.state.start) % 33);
    return Math.min(nextSecond, nextFrame);
  }

  tick() {
    Native.pump();
    this.observeGeometry();
    this.state.ticks++;
    if (this.selfTest) {
      if (this.state.ticks === 1) {
        this.key(32);
        this.check(this.state.running, 'start');
      }
      if (this.state.ticks === 2) {
        this.key(32);
        this.check(this.state.split !== null, 'split');
      }
      if (this.state.ticks === 3) {
        this.key(82);
        this.check(!this.state.running, 'reset');
      }
      if (this.state.ticks === 4) {
        this.key(78);
        this.check(this.state.overlay === 'notify', 'notification');
        this.key(27);
      }
      if (this.state.ticks === 5 && this.topmostSupported !== false) {
        this.state.menu = true;
        const size = Math.min(this.width, this.height);
        this.click((this.width - size) / 2 + (100 * size) / 250, (this.height - size) / 2 + (92 * size) / 250);
        this.check(this.state.menu, 'always on top checkbox keeps menu open');
      }
      if (this.state.ticks === 6) {
        console.log('clock self-test passed');
        this.quit();
        return 0;
      }
    }
    const second = Math.floor(Date.now() / 1000);
    if (second !== this.lastDrawSecond || this.state.running) {
      this.lastDrawSecond = second;
      this.requestDraw();
    }
    return 1;
  }

}

new Clock(new Adapter()).start();
