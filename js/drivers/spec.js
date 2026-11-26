// Declarative driver: a JSON "device spec" describes the vendor protocol as
// packet templates, so new keyboards can be added without writing code.
// See docs/ADDING_A_KEYBOARD.md and specs/TEMPLATE.json.

import { Driver, sleep } from './base.js';
import { HidChannel, collectionsOf } from '../hid.js';
import { builtinLayout } from '../layouts.js';
import { parseKle, normalise } from '../kle.js';
import { byId } from '../keycodes.js';
import { render } from './template.js';

const num = (v) => (typeof v === 'string' ? parseInt(v, v.startsWith('0x') ? 16 : 10) : v);

export function specMatchesDevice(spec, device) {
  return (spec.match || []).some((m) => {
    if (m.vendorId != null && num(m.vendorId) !== device.vendorId) return false;
    if (m.productId != null && num(m.productId) !== device.productId) return false;
    if (m.usagePage != null || m.usage != null) {
      return collectionsOf(device).some((c) =>
        (m.usagePage == null || num(m.usagePage) === c.usagePage) && (m.usage == null || num(m.usage) === c.usage));
    }
    return true;
  });
}

export function validateSpec(spec) {
  const errors = [];
  if (!spec || typeof spec !== 'object') return ['Spec must be a JSON object.'];
  if (!spec.name) errors.push('"name" is required.');
  if (!Array.isArray(spec.match) || !spec.match.length) errors.push('"match" must list at least one { vendorId, productId }.');
  if (!spec.transport?.length) errors.push('"transport.length" (report size in bytes) is required.');
  if (!spec.layout) errors.push('"layout" is required (built-in id or { "kle": [...] }).');
  if (!spec.keymap && !spec.lighting) errors.push('Spec defines neither "keymap" nor "lighting".');
  if (spec.lighting && !['perLed', 'frame'].includes(spec.lighting.mode)) errors.push('"lighting.mode" must be "perLed" or "frame".');
  return errors;
}

export function layoutForSpec(spec) {
  if (typeof spec.layout === 'string') return builtinLayout(spec.layout);
  if (spec.layout?.kle) {
    const keys = parseKle(spec.layout.kle).map((k) => ({ id: k.labels[0], x: k.x, y: k.y, w: k.w, h: k.h, r: k.r, rx: k.rx, ry: k.ry }));
    return normalise({ name: spec.name, keys });
  }
  throw new Error('Unsupported layout in spec');
}

function indexMap(def, layout) {
  if (def === 'order' || def == null) return new Map(layout.keys.map((k, i) => [k.id, i]));
  return new Map(Object.entries(def).map(([k, v]) => [k, num(v)]));
}

export class SpecDriver extends Driver {
  static id = 'spec';
  static label = 'Device spec (declarative)';
  static description = 'Vendor keyboards described by a JSON protocol spec.';

  static match(devices, ctx) {
    return (ctx.specs || []).some((s) => devices.some((d) => specMatchesDevice(s, d))) ? 50 : 0;
  }

  async connect() {
    const spec = this.ctx.spec || (this.ctx.specs || []).find((s) => this.ctx.devices.some((d) => specMatchesDevice(s, d)));
    if (!spec) throw new Error('No matching device spec.');
    const errors = validateSpec(spec);
    if (errors.length) throw new Error(errors.join(' '));
    this.spec = spec;
    const dev = this.ctx.devices.find((d) => specMatchesDevice(spec, d)) || this.ctx.forceDevice;
    if (!dev) throw new Error('The connected device does not match this spec. Select an interface in the Protocol Lab to force it.');
    this.ch = new HidChannel(dev, { log: this.ctx.log });
    await this.ch.open();

    this.t = { type: 'output', reportId: 0, delayMs: 0, awaitReply: false, replyTimeoutMs: 500, ...spec.transport };
    this.layout = layoutForSpec(spec);
    this.keyIndex = indexMap(spec.keyIndex, this.layout);
    this.ledIndex = indexMap(spec.ledIndex ?? spec.keyIndex, this.layout);
    this.ledCount = spec.ledCount ?? Math.max(0, ...this.ledIndex.values()) + 1;

    this.info = {
      name: spec.name,
      details: [
        ['Report', `${this.t.type} #${this.t.reportId}, ${this.t.length} bytes`],
        ['LEDs', String(this.ledCount)],
      ],
    };
    this.caps.keymap = !!spec.keymap?.set;
    this.caps.layers = spec.layers || 1;
    this.caps.perKeyLighting = !!spec.lighting;
    this.caps.save = Array.isArray(spec.save) && spec.save.length > 0;
    this.caps.persistentColors = !!spec.lighting?.persistent;
    this.caps.notes = spec.notes ? [].concat(spec.notes) : [];
  }

  async disconnect() { await this.ch?.close(); }

  supportsKeycode(k) {
    if (k.layer) return false;
    if (k.hid != null || k.raw) return true;
    return k.consumer != null && !!this.spec.keymap?.setMedia;
  }

  baseVars() {
    return { ledCount: this.ledCount, keyCount: this.keyIndex.size };
  }

  async send(template, vars) {
    const bytes = render(template, { ...this.baseVars(), ...vars }, this.t.length);
    if (this.t.type === 'feature') {
      await this.ch.exclusive(() => this.ch.sendFeature(this.t.reportId, bytes));
      if (this.t.awaitReply) await this.ch.exclusive(() => this.ch.receiveFeature(this.t.reportId));
    } else if (this.t.awaitReply) {
      await this.ch.request(bytes, { reportId: this.t.reportId, length: this.t.length, timeout: this.t.replyTimeoutMs });
    } else {
      await this.ch.exclusive(() => this.ch.sendOutput(this.t.reportId, bytes));
    }
    if (this.t.delayMs) await sleep(this.t.delayMs);
  }

  async sendAll(list, vars = {}) {
    for (const p of list || []) await this.send(p, vars);
  }

  async setKey(layer, keyId, keycodeId) {
    const km = this.spec.keymap;
    const key = this.keyIndex.get(keyId);
    if (key == null) throw new Error(`Key ${keyId} has no index in this spec.`);
    const k = byId(keycodeId);
    let template = km.set;
    const vars = { layer, key };
    if (k.consumer != null && k.hid == null) {
      if (!km.setMedia) throw new Error('This device spec has no media-key command.');
      template = km.setMedia;
      vars.consumer = k.consumer;
    } else if (k.hid != null) {
      vars.code = k.hid;
    } else if (k.raw) {
      vars.code = k.qmk;
    } else {
      throw new Error(`${k.label} is not supported by this keyboard.`);
    }
    await this.sendAll(km.begin, vars);
    await this.send(template, vars);
    await this.sendAll(km.end, vars);
  }

  async setColors(colors) {
    const L = this.spec.lighting;
    const ledColors = Array.from({ length: this.ledCount }, () => ({ r: 0, g: 0, b: 0 }));
    for (const [keyId, idx] of this.ledIndex) {
      const c = colors.get(keyId);
      if (c && idx < this.ledCount) ledColors[idx] = c;
    }
    await this.sendAll(L.begin);
    if (L.mode === 'perLed') {
      for (let led = 0; led < ledColors.length; led++) await this.send(L.set, { led, ...ledColors[led] });
    } else {
      const f = { order: 'rgb', planar: false, chunkSize: this.t.length - 8, ...L.frame };
      const order = f.order.toLowerCase().split('');
      let frame;
      if (f.planar) frame = order.flatMap((ch) => ledColors.map((c) => c[ch]));
      else frame = ledColors.flatMap((c) => order.map((ch) => c[ch]));
      if (f.stride && f.stride > order.length && !f.planar) {
        frame = ledColors.flatMap((c) => [...order.map((ch) => c[ch]), ...new Array(f.stride - order.length).fill(0)]);
      }
      let chunk = 0;
      for (let offset = 0; offset < frame.length; offset += f.chunkSize, chunk++) {
        const data = frame.slice(offset, offset + f.chunkSize);
        await this.send(f.packet, { chunk, offset, chunkLen: data.length, data });
      }
    }
    await this.sendAll(L.end);
  }

  async save() {
    await this.sendAll(this.spec.save);
  }
}
