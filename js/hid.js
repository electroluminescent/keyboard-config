// Thin wrapper around WebHID with a serialised request/response queue.

export const webHidSupported = () => typeof navigator !== 'undefined' && 'hid' in navigator;

export const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' ');

export function parseHex(text) {
  const clean = text.replace(/0x/gi, '').replace(/[^0-9a-f]/gi, ' ').trim();
  if (!clean) return new Uint8Array();
  return Uint8Array.from(clean.split(/\s+/).flatMap((tok) => {
    if (tok.length % 2) tok = '0' + tok;
    return tok.match(/../g).map((b) => parseInt(b, 16));
  }));
}

export function fmtId(n) {
  return '0x' + n.toString(16).toUpperCase().padStart(4, '0');
}

/** All top-level collections of a HIDDevice, flattened. */
export function collectionsOf(device) {
  return (device.collections || []).map((c) => ({
    usagePage: c.usagePage,
    usage: c.usage,
    inputReports: (c.inputReports || []).map((r) => r.reportId),
    outputReports: (c.outputReports || []).map((r) => r.reportId),
    featureReports: (c.featureReports || []).map((r) => r.reportId),
  }));
}

export function isVendorInterface(device) {
  return collectionsOf(device).some((c) => c.usagePage >= 0xff00);
}

export class HidChannel {
  constructor(device, { log } = {}) {
    this.device = device;
    this.log = log || (() => {});
    this.queue = Promise.resolve();
    this.listeners = new Set();
    this.waiters = [];
    this._onInput = (e) => {
      const data = new Uint8Array(e.data.buffer, e.data.byteOffset, e.data.byteLength).slice();
      this.log('in', e.reportId, data);
      const waiter = this.waiters.shift();
      if (waiter) waiter.resolve(data);
      for (const l of this.listeners) l(e.reportId, data);
    };
  }

  get label() {
    const d = this.device;
    return `${d.productName || 'HID device'} (${fmtId(d.vendorId)}:${fmtId(d.productId)})`;
  }

  async open() {
    if (!this.device.opened) await this.device.open();
    this.device.addEventListener('inputreport', this._onInput);
  }

  async close() {
    this.device.removeEventListener('inputreport', this._onInput);
    for (const w of this.waiters.splice(0)) w.reject(new Error('Device closed'));
    if (this.device.opened) await this.device.close();
  }

  onInput(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  async sendOutput(reportId, bytes) {
    this.log('out', reportId, bytes);
    await this.device.sendReport(reportId, bytes);
  }

  async sendFeature(reportId, bytes) {
    this.log('feat-out', reportId, bytes);
    await this.device.sendFeatureReport(reportId, bytes);
  }

  async receiveFeature(reportId) {
    const dv = await this.device.receiveFeatureReport(reportId);
    const data = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength).slice();
    this.log('feat-in', reportId, data);
    return data;
  }

  /** Run `fn` exclusively (serialises all traffic on this channel). */
  exclusive(fn) {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  /** Send an output report and resolve with the next input report. */
  request(bytes, { reportId = 0, length = bytes.length, timeout = 1000 } = {}) {
    return this.exclusive(async () => {
      const buf = new Uint8Array(length);
      buf.set(bytes.slice(0, length));
      const reply = new Promise((resolve, reject) => {
        const w = { resolve, reject };
        this.waiters.push(w);
        setTimeout(() => {
          const i = this.waiters.indexOf(w);
          if (i >= 0) { this.waiters.splice(i, 1); reject(new Error(`No reply within ${timeout} ms`)); }
        }, timeout);
      });
      await this.sendOutput(reportId, buf);
      return reply;
    });
  }
}
