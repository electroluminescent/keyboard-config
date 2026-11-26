// QMK firmware driver: VIA raw-HID protocol, plus Vial extensions
// (embedded keyboard definition + VialRGB per-key "direct" lighting).
//
// Transport: vendor interface usage page 0xFF60 / usage 0x61, 32-byte
// output reports answered by 32-byte input reports.

import { Driver } from './base.js';
import { HidChannel, collectionsOf } from '../hid.js';
import { layoutFromViaDefinition } from '../kle.js';
import { decompress } from '../lzma.js';
import { byId, fromQmk } from '../keycodes.js';
import { rgbToHsv } from '../color.js';

const CMD = {
  GET_PROTOCOL_VERSION: 0x01,
  GET_KEYCODE: 0x04,
  SET_KEYCODE: 0x05,
  CUSTOM_SET_VALUE: 0x07, // a.k.a. lighting_set_value
  CUSTOM_GET_VALUE: 0x08, // a.k.a. lighting_get_value
  CUSTOM_SAVE: 0x09, // a.k.a. lighting_save
  GET_LAYER_COUNT: 0x11,
  GET_BUFFER: 0x12,
  VIAL: 0xfe,
  UNHANDLED: 0xff,
};

const VIAL = { GET_KEYBOARD_ID: 0x00, GET_SIZE: 0x01, GET_DEFINITION: 0x02 };
const VIALRGB = {
  GET_INFO: 0x40, GET_MODE: 0x41, GET_SUPPORTED: 0x42, GET_NUMBER_LEDS: 0x43, GET_LED_INFO: 0x44,
  SET_MODE: 0x41, DIRECT_FASTSET: 0x42,
};
const VIALRGB_EFFECT_NAMES = { 0: 'Off', 1: 'Direct (per-key)', 2: 'Solid color' };

// Layer keycode bases: QMK keycode v2 (VIA protocol >= 12 / Vial protocol >= 6) vs legacy.
const LAYER_RANGES = {
  modern: { TO: 0x5200, MO: 0x5220, TG: 0x5260 },
  legacy: { TO: 0x5010, MO: 0x5100, TG: 0x5300 },
};

// VIA custom-value channels (protocol >= 12) and legacy lighting value ids.
const CH_RGBLIGHT = 2;
const CH_RGB_MATRIX = 3;
const VAL = { brightness: 1, effect: 2, speed: 3, color: 4 };
const LEGACY_VAL = { brightness: 0x80, effect: 0x81, speed: 0x82, color: 0x83 };

const PAGE = 0xff60;
const USAGE = 0x61;

export class ViaDriver extends Driver {
  static id = 'via';
  static label = 'QMK (VIA / Vial)';
  static description = 'Keyboards running QMK firmware with VIA or Vial support.';

  static match(devices) {
    return devices.some((d) => collectionsOf(d).some((c) => c.usagePage === PAGE && c.usage === USAGE)) ? 100 : 0;
  }

  async connect() {
    const dev = this.ctx.devices.find((d) => collectionsOf(d).some((c) => c.usagePage === PAGE && c.usage === USAGE));
    this.ch = new HidChannel(dev, { log: this.ctx.log });
    await this.ch.open();

    const v = await this.cmd([CMD.GET_PROTOCOL_VERSION]);
    if (v[0] !== CMD.GET_PROTOCOL_VERSION) throw new Error('Device did not answer the VIA protocol handshake.');
    this.protocol = (v[1] << 8) | v[2];

    const vial = await this.cmd([CMD.VIAL, VIAL.GET_KEYBOARD_ID]);
    this.isVial = vial[0] !== CMD.UNHANDLED && !(vial[0] === CMD.VIAL && vial[1] === VIAL.GET_KEYBOARD_ID);
    this.vialProtocol = this.isVial ? vial[0] | (vial[1] << 8) | (vial[2] << 16) | (vial[3] << 24) : null;
    this.layerRanges = (this.isVial ? this.vialProtocol >= 6 : this.protocol >= 12) ? LAYER_RANGES.modern : LAYER_RANGES.legacy;

    const lc = await this.cmd([CMD.GET_LAYER_COUNT]);
    const layers = lc[0] === CMD.GET_LAYER_COUNT ? lc[1] : 1;

    this.info = {
      name: dev.productName || 'QMK keyboard',
      details: [
        ['Firmware', this.isVial ? `Vial (protocol ${this.vialProtocol})` : 'VIA'],
        ['VIA protocol', String(this.protocol)],
        ['Layers', String(layers)],
      ],
    };
    this.caps.layers = layers;
    this.caps.notes = [];

    if (this.isVial) {
      try {
        const def = await this.readVialDefinition();
        this.applyDefinition(def);
      } catch (e) {
        this.caps.notes.push(`Could not read the embedded Vial layout (${e.message}). Load the keyboard's VIA/Vial JSON instead.`);
      }
    }
    if (!this.definition) {
      this.needsDefinition = true;
      this.caps.notes.push('VIA keyboards do not report their physical layout. Load the keyboard\'s VIA definition JSON (from the VIA keyboards repository or the vendor) to map keys.');
    }

    await this.probeLighting();
  }

  async disconnect() {
    await this.ch?.close();
  }

  cmd(bytes, timeout = 1000) {
    return this.ch.request(Uint8Array.from(bytes), { length: 32, timeout });
  }

  async readVialDefinition() {
    const s = await this.cmd([CMD.VIAL, VIAL.GET_SIZE]);
    const size = s[0] | (s[1] << 8) | (s[2] << 16) | (s[3] << 24);
    if (!size || size > 1 << 20) throw new Error('bad definition size');
    const buf = new Uint8Array(Math.ceil(size / 32) * 32);
    for (let page = 0; page * 32 < size; page++) {
      const chunk = await this.cmd([CMD.VIAL, VIAL.GET_DEFINITION, page & 0xff, page >> 8]);
      buf.set(chunk.slice(0, 32), page * 32);
    }
    const json = new TextDecoder().decode(decompress(buf.subarray(0, size)));
    return JSON.parse(json);
  }

  /** Accept a VIA/Vial definition object (matrix + layouts.keymap). */
  applyDefinition(def) {
    if (!def?.matrix?.rows || !def?.matrix?.cols) throw new Error('Definition has no matrix size.');
    this.definition = def;
    this.rows = def.matrix.rows;
    this.cols = def.matrix.cols;
    this.layout = layoutFromViaDefinition(def);
    if (def.name) this.info.name = def.name;
    this.caps.keymap = true;
    this.caps.readKeymap = true;
    this.needsDefinition = false;
    this.caps.notes = this.caps.notes.filter((n) => !n.startsWith('VIA keyboards do not report'));
    this.mapLeds();
  }

  /** Fallback when no definition is available: a plain rows x cols grid. */
  applyMatrixGrid(rows, cols) {
    const keymap = [];
    for (let r = 0; r < rows; r++) keymap.push(Array.from({ length: cols }, (_, c) => `${r},${c}`));
    this.applyDefinition({ name: this.info.name, matrix: { rows, cols }, layouts: { keymap } });
  }

  // ---------- Keymap ----------

  supportsKeycode(k) {
    if (k.layer) return k.layer.n < this.caps.layers;
    return k.qmk != null;
  }

  encode(keycodeId) {
    const k = byId(keycodeId);
    if (!k) throw new Error(`Unknown keycode ${keycodeId}`);
    if (k.layer) return this.layerRanges[k.layer.fn] + k.layer.n;
    if (k.qmk == null) throw new Error(`${k.label} cannot be assigned on this keyboard`);
    return k.qmk;
  }

  decode(value) {
    return fromQmk(value, this.layerRanges).id;
  }

  async readKeymap(layer) {
    const total = this.rows * this.cols * 2;
    const base = layer * total;
    const bytes = new Uint8Array(total);
    for (let off = 0; off < total; off += 28) {
      const size = Math.min(28, total - off);
      const o = base + off;
      const r = await this.cmd([CMD.GET_BUFFER, o >> 8, o & 0xff, size]);
      if (r[0] !== CMD.GET_BUFFER) throw new Error('Keymap read rejected by firmware.');
      bytes.set(r.slice(4, 4 + size), off);
    }
    const map = {};
    for (const key of this.layout.keys) {
      const [row, col] = key.matrix;
      const i = (row * this.cols + col) * 2;
      map[key.id] = this.decode((bytes[i] << 8) | bytes[i + 1]);
    }
    return map;
  }

  async setKey(layer, keyId, keycodeId) {
    const key = this.layout.keys.find((k) => k.id === keyId);
    const value = this.encode(keycodeId);
    const [row, col] = key.matrix;
    const r = await this.cmd([CMD.SET_KEYCODE, layer, row, col, value >> 8, value & 0xff]);
    if (r[0] !== CMD.SET_KEYCODE) throw new Error('Firmware rejected the key change.');
  }

  // ---------- Lighting ----------

  async probeLighting() {
    this.light = null;
    if (this.isVial) {
      const info = await this.cmd([CMD.CUSTOM_GET_VALUE, VIALRGB.GET_INFO]);
      const version = info[2] | (info[3] << 8);
      if (info[0] === CMD.CUSTOM_GET_VALUE && version > 0) {
        this.light = { kind: 'vialrgb', maxBrightness: info[4] || 255 };
        await this.setupVialRgb();
        return;
      }
    }
    // VIA custom channels (protocol >= 12): RGB matrix, then RGB light.
    if (this.protocol >= 12) {
      for (const ch of [CH_RGB_MATRIX, CH_RGBLIGHT]) {
        const r = await this.cmd([CMD.CUSTOM_GET_VALUE, ch, VAL.brightness]);
        if (r[0] === CMD.CUSTOM_GET_VALUE) {
          this.light = { kind: 'via', channel: ch };
          break;
        }
      }
    } else {
      const r = await this.cmd([CMD.CUSTOM_GET_VALUE, LEGACY_VAL.brightness]);
      if (r[0] === CMD.CUSTOM_GET_VALUE) this.light = { kind: 'via-legacy' };
    }
    if (this.light) {
      this.caps.effects = Array.from({ length: 64 }, (_, i) => ({ id: i, name: i === 0 ? 'Off / none' : `Effect ${i}` }));
      this.caps.save = true;
      this.caps.notes.push('Stock VIA firmware only exposes global lighting effects. Per-key colours need Vial (VialRGB) or a vendor protocol.');
    }
  }

  async setupVialRgb() {
    const n = await this.cmd([CMD.CUSTOM_GET_VALUE, VIALRGB.GET_NUMBER_LEDS]);
    const count = n[2] | (n[3] << 8);
    this.leds = [];
    for (let i = 0; i < count; i++) {
      const r = await this.cmd([CMD.CUSTOM_GET_VALUE, VIALRGB.GET_LED_INFO, i & 0xff, i >> 8]);
      this.leds.push({ index: i, x: r[2], y: r[3], flags: r[4], row: r[5], col: r[6] });
    }
    // Supported effect ids, paged.
    const effects = [];
    let gt = 0;
    for (let guard = 0; guard < 32; guard++) {
      const r = await this.cmd([CMD.CUSTOM_GET_VALUE, VIALRGB.GET_SUPPORTED, gt & 0xff, gt >> 8]);
      let done = false;
      for (let i = 2; i + 1 < 32; i += 2) {
        const id = r[i] | (r[i + 1] << 8);
        if (id === 0xffff) { done = true; break; }
        if (id > gt) effects.push(id);
      }
      if (done || !effects.length || effects[effects.length - 1] === gt) break;
      gt = effects[effects.length - 1];
    }
    if (!effects.includes(0)) effects.unshift(0);
    this.caps.effects = effects.map((id) => ({ id, name: VIALRGB_EFFECT_NAMES[id] || `Effect ${id}` }));
    this.caps.perKeyLighting = effects.includes(1);
    this.caps.save = true;
    this.caps.notes.push(`${count} LEDs found.`);
    if (this.caps.perKeyLighting) {
      this.caps.notes.push('Vial stores per-key colours in RAM only; this app re-applies your saved colours each time you connect.');
    }
    this.mapLeds();
  }

  mapLeds() {
    if (!this.leds || !this.layout) return;
    const byMatrix = new Map(this.layout.keys.map((k) => [k.id, k]));
    this.ledToKey = this.leds.map((l) => (l.row === 0xff ? null : byMatrix.has(`${l.row},${l.col}`) ? `${l.row},${l.col}` : null));
  }

  async getEffect() {
    if (!this.light) return null;
    if (this.light.kind === 'vialrgb') {
      const r = await this.cmd([CMD.CUSTOM_GET_VALUE, VIALRGB.GET_MODE]);
      return { effect: r[2] | (r[3] << 8), speed: r[4], hsv: { h: r[5], s: r[6], v: r[7] }, brightness: Math.round((r[7] / this.light.maxBrightness) * 100) };
    }
    const get = async (name) => {
      const r = this.light.kind === 'via'
        ? await this.cmd([CMD.CUSTOM_GET_VALUE, this.light.channel, VAL[name]])
        : await this.cmd([CMD.CUSTOM_GET_VALUE, LEGACY_VAL[name]]);
      return this.light.kind === 'via' ? r.slice(3) : r.slice(2);
    };
    const [b, e, s, c] = [await get('brightness'), await get('effect'), await get('speed'), await get('color')];
    return { effect: e[0], speed: s[0], brightness: Math.round((b[0] / 255) * 100), hsv: { h: c[0], s: c[1], v: b[0] } };
  }

  async setEffect({ effect, speed = 128, brightness = 100, color = { r: 255, g: 255, b: 255 } }) {
    if (!this.light) throw new Error('No lighting control found on this keyboard.');
    const hsv = rgbToHsv(color);
    if (this.light.kind === 'vialrgb') {
      const v = Math.round((brightness / 100) * this.light.maxBrightness);
      await this.cmd([CMD.CUSTOM_SET_VALUE, VIALRGB.SET_MODE, effect & 0xff, effect >> 8, speed, hsv.h, hsv.s, v]);
      this.mode = effect;
      return;
    }
    const b = Math.round((brightness / 100) * 255);
    const set = (name, ...data) => (this.light.kind === 'via'
      ? this.cmd([CMD.CUSTOM_SET_VALUE, this.light.channel, VAL[name], ...data])
      : this.cmd([CMD.CUSTOM_SET_VALUE, LEGACY_VAL[name], ...data]));
    await set('effect', effect);
    await set('brightness', b);
    await set('speed', speed);
    await set('color', hsv.h, hsv.s);
  }

  async setColors(colors) {
    if (!this.caps.perKeyLighting) return super.setColors();
    const cur = await this.getEffect();
    if (cur.effect !== 1) {
      await this.cmd([CMD.CUSTOM_SET_VALUE, VIALRGB.SET_MODE, 1, 0, cur.speed, cur.hsv.h, cur.hsv.s, this.light.maxBrightness]);
    }
    const scaleV = this.light.maxBrightness / 255;
    const hsvs = this.leds.map((_, i) => {
      const keyId = this.ledToKey?.[i];
      const c = (keyId && colors.get(keyId)) || colors.get('__underglow') || { r: 0, g: 0, b: 0 };
      const hsv = rgbToHsv(c);
      return [hsv.h, hsv.s, Math.round(hsv.v * scaleV)];
    });
    const PER_PACKET = 9; // (32 - 5 header bytes) / 3
    for (let first = 0; first < hsvs.length; first += PER_PACKET) {
      const batch = hsvs.slice(first, first + PER_PACKET);
      await this.cmd([CMD.CUSTOM_SET_VALUE, VIALRGB.DIRECT_FASTSET, first & 0xff, first >> 8, batch.length, ...batch.flat()]);
    }
  }

  /** Keys that have at least one LED (for the lighting view). */
  litKeys() {
    if (!this.ledToKey) return null;
    return new Set(this.ledToKey.filter(Boolean));
  }

  async save() {
    if (!this.light) return;
    if (this.light.kind === 'via') await this.cmd([CMD.CUSTOM_SAVE, this.light.channel, 0]);
    else await this.cmd([CMD.CUSTOM_SAVE]);
  }
}
