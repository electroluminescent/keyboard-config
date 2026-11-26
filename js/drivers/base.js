// Driver contract. Every keyboard family implements this interface.
//
//   static id / label / description
//   static match(devices, ctx)  -> number   (0 = not supported, higher wins)
//
//   info          { name, details: [[label, value], ...] }
//   caps          { keymap, layers, readKeymap, perKeyLighting, effects, save, persistentColors }
//   layout        { name, width, height, keys: [{ id, x, y, w, h, r?, rx?, ry?, matrix? }] }
//   connect()                       open the device and populate info/caps/layout
//   disconnect()
//   readKeymap(layer)               -> { [keyId]: keycodeId }
//   setKey(layer, keyId, keycodeId)
//   setColors(colors)               colors: Map<keyId, {r,g,b}> (full frame)
//   getEffect() / setEffect({ effect, speed, brightness, color })
//   save()                          persist to device memory, when supported

export class Driver {
  constructor(ctx) {
    this.ctx = ctx;
    this.log = ctx.log || (() => {});
    this.info = { name: 'Keyboard', details: [] };
    this.caps = {
      keymap: false,
      layers: 1,
      readKeymap: false,
      perKeyLighting: false,
      effects: null, // [{ id, name }]
      save: false,
      persistentColors: false,
      notes: [],
    };
    this.layout = null;
  }
  /** Whether a keycode entry (from keycodes.js) can be assigned with this driver. */
  supportsKeycode() { return true; }
  async connect() {}
  async disconnect() {}
  async readKeymap() { return {}; }
  async setKey() { throw new Error('This keyboard does not support key remapping through this driver.'); }
  async setColors() { throw new Error('This keyboard does not support per-key lighting through this driver.'); }
  async getEffect() { return null; }
  async setEffect() { throw new Error('No lighting effects available.'); }
  async save() {}
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
