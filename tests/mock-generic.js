// Fake budget RGB keyboard with a vendor interface, used by tests/e2e.py.
// Mimics Chrome's behaviour: writes with a wrong report ID or length fail.
(() => {
  const R = (reportId, bytes) => ({ reportId, items: [{ reportSize: 8, reportCount: bytes }] });
  class D extends EventTarget {
    constructor(collections) {
      super();
      this.opened = false; this.vendorId = 0x0c45; this.productId = 0x652f; this.productName = 'Generic RGB Keyboard';
      this.collections = collections;
    }
    reports(type) { return this.collections.filter((c) => !(c.usagePage === 1 && (c.usage === 6 || c.usage === 2))).flatMap((c) => c[type]); }
    check(type, id, data) {
      const r = this.reports(type).find((x) => x.reportId === id);
      const len = r && r.items[0].reportCount;
      if (!r || len !== data.byteLength) throw new DOMException(`Failed to write the ${type === 'featureReports' ? 'feature ' : ''}report.`, 'NotAllowedError');
    }
    async open() { this.opened = true; }
    async close() { this.opened = false; }
    async sendReport(id, data) { this.check('outputReports', id, data); (window.__sent ||= []).push(['out', id, data.byteLength]); }
    async sendFeatureReport(id, data) { this.check('featureReports', id, data); (window.__sent ||= []).push(['feat', id, data.byteLength]); }
    async receiveFeatureReport(id) {
      const r = this.reports('featureReports').find((x) => x.reportId === id);
      if (!r) throw new DOMException('Failed to receive the feature report.', 'NotAllowedError');
      const b = new Uint8Array(r.items[0].reportCount); b[0] = 0x06; b[1] = 0x83;
      return new DataView(b.buffer);
    }
  }
  const kbd = new D([{ usagePage: 1, usage: 6, inputReports: [R(0, 8)], outputReports: [R(0, 1)], featureReports: [] }]);
  const vendor = new D([
    { usagePage: 0x0c, usage: 1, inputReports: [R(3, 2)], outputReports: [], featureReports: [] },
    { usagePage: 0xff13, usage: 1, inputReports: [R(4, 63)], outputReports: [R(4, 63)], featureReports: [R(6, 519)] },
  ]);
  const hid = new EventTarget();
  hid.requestDevice = async () => [kbd, vendor];
  hid.getDevices = async () => [];
  Object.defineProperty(navigator, 'hid', { value: hid });
})();
