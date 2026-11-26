// Browser-side fake WebHID device that speaks the VIA + Vial + VialRGB
// protocols. Used by tests/e2e.py; also handy for UI work without hardware.
// Install before the app loads: window.__MOCK_VIAL_DEF_B64 = '<xz definition, base64>'.
(() => {
  const defBytes = Uint8Array.from(atob(window.__MOCK_VIAL_DEF_B64), (c) => c.charCodeAt(0));
  const ROWS = 2;
  const COLS = 4;
  const LAYERS = 4;
  const keymap = new Uint16Array(LAYERS * ROWS * COLS);
  // Layer 0: Esc Q W E / Ctrl A S D (QMK basic codes = HID usages)
  [0x29, 0x14, 0x1a, 0x08, 0xe0, 0x04, 0x16, 0x07].forEach((v, i) => { keymap[i] = v; });
  for (let i = ROWS * COLS; i < keymap.length; i++) keymap[i] = 0x0001; // KC_TRNS
  keymap[ROWS * COLS + 1] = 0x5220 + 2; // layer 1, key (0,1): MO(2) in modern encoding

  // 8 per-key LEDs + 2 underglow LEDs (row 0xFF)
  const leds = [];
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) leds.push({ x: c * 60, y: r * 60, flags: 4, row: r, col: c });
  leds.push({ x: 0, y: 64, flags: 2, row: 0xff, col: 0xff }, { x: 224, y: 64, flags: 2, row: 0xff, col: 0xff });
  const frame = leds.map(() => [0, 0, 0]);
  let mode = { id: 2, speed: 128, h: 0, s: 0, v: 200 };
  const supported = [0, 1, 2, 3, 4, 5, 6];
  const log = { sent: [], frame, keymap, get mode() { return mode; } };

  function handle(d) {
    const r = new Uint8Array(32);
    r.set(d);
    switch (d[0]) {
      case 0x01: r[1] = 0; r[2] = 9; break; // VIA protocol 9 (Vial)
      case 0x11: r[1] = LAYERS; break;
      case 0x12: {
        const off = (d[1] << 8) | d[2];
        const size = d[3];
        for (let i = 0; i < size; i++) {
          const byte = off + i;
          const v = keymap[byte >> 1];
          r[4 + i] = byte & 1 ? v & 0xff : v >> 8;
        }
        break;
      }
      case 0x05: keymap[d[1] * ROWS * COLS + d[2] * COLS + d[3]] = (d[4] << 8) | d[5]; break;
      case 0x04: { const v = keymap[d[1] * ROWS * COLS + d[2] * COLS + d[3]]; r[4] = v >> 8; r[5] = v & 0xff; break; }
      case 0xfe: {
        r.fill(0);
        if (d[1] === 0x00) { r[0] = 6; r.set([1, 2, 3, 4, 5, 6, 7, 8], 4); } // vial protocol 6 + uid
        if (d[1] === 0x01) { const n = defBytes.length; r[0] = n & 0xff; r[1] = (n >> 8) & 0xff; r[2] = (n >> 16) & 0xff; r[3] = n >>> 24; }
        if (d[1] === 0x02) { const page = d[2] | (d[3] << 8); r.set(defBytes.subarray(page * 32, page * 32 + 32)); }
        break;
      }
      case 0x08: {
        const a = 2;
        if (d[1] === 0x40) { r[a] = 1; r[a + 1] = 0; r[a + 2] = 200; } // version 1, max brightness 200
        else if (d[1] === 0x41) { r[a] = mode.id & 0xff; r[a + 1] = mode.id >> 8; r[a + 2] = mode.speed; r[a + 3] = mode.h; r[a + 4] = mode.s; r[a + 5] = mode.v; }
        else if (d[1] === 0x42) {
          const gt = d[a] | (d[a + 1] << 8);
          const rest = supported.filter((x) => x > gt);
          let i = 0;
          for (; i < rest.length && (i + 1) * 2 < 30; i++) { r[a + i * 2] = rest[i] & 0xff; r[a + i * 2 + 1] = rest[i] >> 8; }
          for (let j = a + i * 2; j < 32; j++) r[j] = 0xff;
        } else if (d[1] === 0x43) { r[a] = leds.length; r[a + 1] = 0; }
        else if (d[1] === 0x44) { const l = leds[d[a] | (d[a + 1] << 8)]; r.set([l.x, l.y, l.flags, l.row, l.col], a); }
        else r[0] = 0xff;
        break;
      }
      case 0x07: {
        const a = 2;
        if (d[1] === 0x41) mode = { id: d[a] | (d[a + 1] << 8), speed: d[a + 2], h: d[a + 3], s: d[a + 4], v: d[a + 5] };
        else if (d[1] === 0x42) {
          const first = d[a] | (d[a + 1] << 8);
          const n = d[a + 2];
          for (let i = 0; i < n; i++) frame[first + i] = [d[a + 3 + i * 3], d[a + 4 + i * 3], d[a + 5 + i * 3]];
        }
        break;
      }
      case 0x09: break;
      default: r[0] = 0xff;
    }
    return r;
  }

  class MockDevice extends EventTarget {
    constructor() {
      super();
      this.opened = false;
      this.vendorId = 0xfeed;
      this.productId = 0x0001;
      this.productName = 'Mock Vial Pad';
      const r32 = { reportId: 0, items: [{ reportSize: 8, reportCount: 32 }] };
      this.collections = [{ usagePage: 0xff60, usage: 0x61, inputReports: [r32], outputReports: [r32], featureReports: [] }];
    }
    async open() { this.opened = true; }
    async close() { this.opened = false; }
    async sendReport(reportId, data) {
      const d = new Uint8Array(data.buffer ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) : data);
      log.sent.push(Array.from(d));
      const reply = handle(d);
      setTimeout(() => {
        const ev = new Event('inputreport');
        ev.reportId = 0;
        ev.data = new DataView(reply.buffer);
        ev.device = this;
        this.dispatchEvent(ev);
      }, 1);
    }
    async sendFeatureReport() { throw new Error('not supported'); }
    async receiveFeatureReport() { throw new Error('not supported'); }
  }

  const dev = new MockDevice();
  const hid = new EventTarget();
  hid.requestDevice = async () => [dev];
  hid.getDevices = async () => [];
  Object.defineProperty(navigator, 'hid', { value: hid, configurable: true });
  window.__mockVial = log;
})();
