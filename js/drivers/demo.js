// Simulated keyboard so the app can be explored without hardware.
import { Driver, sleep } from './base.js';
import { builtinLayout } from '../layouts.js';
import { defaultForCode } from '../keycodes.js';

export class DemoDriver extends Driver {
  static id = 'demo';
  static label = 'Demo keyboard (simulated)';
  static description = 'A virtual full-size keyboard for trying the editor.';
  static match() { return 0; }

  async connect() {
    this.layout = builtinLayout(this.ctx.demoLayout || 'ansi-104');
    this.info = { name: 'Demo keyboard', details: [['Keys', String(this.layout.keys.length)]] };
    this.caps = {
      keymap: true, layers: 4, readKeymap: true, perKeyLighting: true, save: true, persistentColors: true,
      effects: [{ id: 0, name: 'Off' }, { id: 1, name: 'Direct (per-key)' }, { id: 2, name: 'Solid color' }, { id: 3, name: 'Breathing' }, { id: 4, name: 'Rainbow wave' }],
      notes: ['Nothing is sent to real hardware. The packet log shows what a driver would do.'],
    };
    this.maps = Array.from({ length: 4 }, (_, layer) => Object.fromEntries(this.layout.keys.map((k) => [
      k.id, layer === 0 ? (defaultForCode(k.id)?.id || 'KC_NO') : 'KC_TRANSPARENT',
    ])));
    this.effect = { effect: 1, speed: 128, brightness: 80, hsv: { h: 0, s: 0, v: 204 } };
    this.trace('connect');
  }

  trace(what, bytes = []) {
    this.log('sim', 0, Uint8Array.from([...new TextEncoder().encode(what).slice(0, 12), ...bytes]));
  }

  async readKeymap(layer) {
    await sleep(30);
    return { ...this.maps[layer] };
  }

  async setKey(layer, keyId, keycodeId) {
    this.maps[layer][keyId] = keycodeId;
    this.trace('setkey', [layer]);
  }

  async setColors(colors) {
    this.trace('frame', [colors.size & 0xff]);
  }

  async getEffect() { return { ...this.effect }; }

  async setEffect(e) {
    this.effect = { ...this.effect, ...e };
    this.trace('effect', [e.effect]);
  }

  async save() { this.trace('save'); }
}
