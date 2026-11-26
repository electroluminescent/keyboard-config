// Automatic interface scan.
//
// Works out how a connected keyboard can be talked to, using only safe steps:
//   1. Parse every HID interface's report descriptor (report IDs + exact byte lengths).
//   2. Try to open each interface.
//   3. Listen passively for unsolicited input reports.
//   4. Read every feature report (GET_REPORT is read-only).
//   5. Run read-only handshakes for known protocol families (VIA/Vial, Logitech HID++).
// It never sends arbitrary or write commands.

import { HidChannel, fmtId, hex } from './hid.js';

// Collections the browser blocks (keyboard / mouse input). Reports on them can't be read or written.
const PROTECTED = [[0x01, 0x02], [0x01, 0x06], [0x01, 0x80]];
// Collections the browser blocks outright (security keys).
const BLOCKED_PAGES = [0xf1d0];

// USB vendor IDs → manufacturer / controller family (hints only).
export const VENDOR_HINTS = {
  0x046d: 'Logitech (HID++ protocol)',
  0x1532: 'Razer',
  0x1b1c: 'Corsair',
  0x1038: 'SteelSeries',
  0x0951: 'Kingston / HyperX',
  0x03f0: 'HP / HyperX',
  0x0b05: 'ASUS (ROG)',
  0x1e7d: 'ROCCAT / Turtle Beach',
  0x2516: 'Cooler Master',
  0x3434: 'Keychron (often QMK/VIA)',
  0x3297: 'ZSA (QMK-based)',
  0xfeed: 'QMK default vendor ID',
  0x0c45: 'Microdia / Sonix controller (used by many budget boards)',
  0x258a: 'SinoWealth controller (used by many budget boards)',
  0x320f: 'Evision controller (used by many budget boards)',
  0x04d9: 'Holtek controller',
  0x0416: 'Winbond / Nuvoton controller',
  0x1a2c: 'China Resource Semico controller',
  0x0e8f: 'GreenAsia controller',
  0x05ac: 'Apple',
  0x045e: 'Microsoft',
  0x046a: 'Cherry',
};

function reportLength(info) {
  const bits = (info.items || []).reduce((sum, it) => sum + (it.reportSize || 0) * (it.reportCount || 0), 0);
  return Math.ceil(bits / 8);
}

/** Report table for one HIDDevice (one interface). */
export function describeInterface(device) {
  return (device.collections || []).map((c) => {
    const map = (list) => (list || []).map((r) => ({ id: r.reportId, len: reportLength(r) }));
    const prot = PROTECTED.some(([p, u]) => p === c.usagePage && u === c.usage) || BLOCKED_PAGES.includes(c.usagePage);
    return {
      usagePage: c.usagePage,
      usage: c.usage,
      vendor: c.usagePage >= 0xff00,
      protected: prot,
      input: map(c.inputReports),
      output: map(c.outputReports),
      feature: map(c.featureReports),
    };
  });
}

/** Look up the descriptor length of a report on a device. */
export function findReport(device, type, reportId) {
  for (const c of describeInterface(device)) {
    if (c.protected) continue;
    const r = c[type].find((x) => x.id === reportId);
    if (r) return r;
  }
  return null;
}

export function usableReports(device, type) {
  return describeInterface(device).filter((c) => !c.protected).flatMap((c) => c[type]);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Scan all interfaces of one physical keyboard.
 * opts.getChannel(device) may return an already-open channel (e.g. owned by a driver).
 */
export async function scanDevices(devices, { log, getChannel, onProgress = () => {}, listenMs = 1500 } = {}) {
  const results = [];
  const ownChannels = [];

  // 1 + 2: descriptor + open
  for (let i = 0; i < devices.length; i++) {
    const device = devices[i];
    const cols = describeInterface(device);
    const r = {
      index: i, device, cols,
      usable: cols.some((c) => !c.protected),
      openError: null, unsolicited: new Map(), featureReads: [], probes: [], score: 0, reasons: [],
    };
    results.push(r);
    if (!r.usable) { r.reasons.push('Only keyboard/mouse input collections, which browsers block.'); continue; }
    onProgress(`Opening interface ${i + 1}…`);
    try {
      let ch = getChannel?.(device);
      if (!ch) {
        ch = new HidChannel(device, { log });
        await ch.open();
        ownChannels.push(ch);
      }
      r.ch = ch;
    } catch (e) {
      r.openError = e.message || String(e);
    }
  }

  // 3: passive listen (all interfaces at once)
  onProgress('Listening for unsolicited reports…');
  const unsubs = results.filter((r) => r.ch).map((r) => r.ch.onInput((id, data) => {
    const prev = r.unsolicited.get(id);
    r.unsolicited.set(id, { id, len: data.length, count: (prev?.count || 0) + 1, sample: prev?.sample || data.slice(0, 16) });
  }));
  await sleep(listenMs);
  unsubs.forEach((u) => u());

  // 4: feature reads
  for (const r of results.filter((x) => x.ch)) {
    for (const c of r.cols.filter((x) => !x.protected)) {
      for (const rep of c.feature) {
        onProgress(`Reading feature report ${rep.id} on interface ${r.index + 1}…`);
        try {
          const data = await r.ch.exclusive(() => r.ch.receiveFeature(rep.id));
          r.featureReads.push({ id: rep.id, ok: true, len: data.length, sample: data.slice(0, 16) });
        } catch (e) {
          r.featureReads.push({ id: rep.id, ok: false, error: e.message || String(e) });
        }
      }
    }
  }

  // 5: known-protocol handshakes (read-only)
  for (const r of results.filter((x) => x.ch)) {
    const via = r.cols.find((c) => c.usagePage === 0xff60 && c.usage === 0x61);
    if (via) {
      onProgress('Trying the QMK VIA handshake…');
      const out = via.output[0] || { id: 0, len: 32 };
      try {
        const v = await r.ch.request(Uint8Array.from([0x01]), { reportId: out.id, length: out.len, timeout: 600 });
        if (v[0] === 0x01) {
          r.probes.push({ name: 'QMK VIA', ok: true, detail: `protocol ${(v[1] << 8) | v[2]}`, transport: { type: 'output', reportId: out.id, length: out.len } });
          const vial = await r.ch.request(Uint8Array.from([0xfe, 0x00]), { reportId: out.id, length: out.len, timeout: 600 });
          if (vial[0] !== 0xff && !(vial[0] === 0xfe && vial[1] === 0x00)) r.probes.push({ name: 'Vial', ok: true, detail: `protocol ${vial[0]}` });
        } else {
          r.probes.push({ name: 'QMK VIA', ok: false, detail: `unexpected reply ${hex(v.slice(0, 4))}` });
        }
      } catch (e) {
        r.probes.push({ name: 'QMK VIA', ok: false, detail: e.message });
      }
    }
    const hidpp = r.cols.find((c) => c.output.some((o) => o.id === 0x10 || o.id === 0x11));
    if (r.device.vendorId === 0x046d && hidpp) {
      onProgress('Trying the Logitech HID++ handshake…');
      const short = hidpp.output.find((o) => o.id === 0x10);
      const long = hidpp.output.find((o) => o.id === 0x11);
      const rep = short || long;
      try {
        // Root feature (index 0) function 1 = getProtocolVersion, software id 0xA, ping byte 0x5A.
        const reply = await r.ch.request(Uint8Array.from([0xff, 0x00, 0x1a, 0x00, 0x00, 0x5a]), { reportId: rep.id, length: rep.len, timeout: 800 });
        if (reply[1] === 0x00 && (reply[2] & 0xf0) === 0x10) {
          r.probes.push({ name: 'Logitech HID++', ok: true, detail: `HID++ ${reply[3]}.${reply[4]}`, transport: { type: 'output', reportId: rep.id, length: rep.len } });
        } else if (reply[1] === 0x8f) {
          r.probes.push({ name: 'Logitech HID++', ok: true, detail: 'HID++ 1.0', transport: { type: 'output', reportId: rep.id, length: rep.len } });
        } else {
          r.probes.push({ name: 'Logitech HID++', ok: false, detail: `unexpected reply ${hex(reply.slice(0, 6))}` });
        }
      } catch (e) {
        r.probes.push({ name: 'Logitech HID++', ok: false, detail: e.message });
      }
    }
  }

  for (const ch of ownChannels) { try { await ch.close(); } catch { /* ignore */ } }

  // Scoring
  for (const r of results) {
    if (!r.usable || r.openError) { r.score = -1; continue; }
    const open = r.cols.filter((c) => !c.protected);
    if (open.some((c) => c.vendor)) { r.score += 40; r.reasons.push('vendor-defined collection'); }
    if (open.some((c) => c.output.length)) { r.score += 20; r.reasons.push('accepts output reports'); }
    if (open.some((c) => c.feature.length)) { r.score += 15; r.reasons.push('has feature reports'); }
    if (r.featureReads.some((f) => f.ok)) { r.score += 10; r.reasons.push('feature reports readable'); }
    if (r.probes.some((p) => p.ok)) { r.score += 100; r.reasons.push(`speaks ${r.probes.filter((p) => p.ok).map((p) => p.name).join(' + ')}`); }
    if (open.every((c) => c.usagePage === 0x0c || c.usagePage === 0x01)) { r.score -= 30; r.reasons.push('standard media/system controls only'); }
  }

  const ranked = results.filter((r) => r.score >= 0).sort((a, b) => b.score - a.score);
  const best = ranked[0] || null;
  let recommendation = null;
  if (best) {
    const known = best.probes.find((p) => p.ok && p.transport);
    const vendorCol = best.cols.find((c) => !c.protected && c.vendor) || best.cols.find((c) => !c.protected);
    let transport = known?.transport;
    if (!transport) {
      const largest = (list) => [...list].sort((a, b) => b.len - a.len)[0];
      const out = largest(vendorCol.output);
      const feat = largest(vendorCol.feature);
      if (out) transport = { type: 'output', reportId: out.id, length: out.len };
      else if (feat) transport = { type: 'feature', reportId: feat.id, length: feat.len };
    }
    recommendation = {
      result: best,
      device: best.device,
      collection: vendorCol,
      transport,
      knownProtocol: known?.name || best.probes.find((p) => p.ok)?.name || null,
    };
  }

  const d0 = devices[0];
  const hints = [];
  if (d0 && VENDOR_HINTS[d0.vendorId]) hints.push(`Vendor ${fmtId(d0.vendorId)}: ${VENDOR_HINTS[d0.vendorId]}.`);
  if (!results.some((r) => r.usable)) hints.push('Every interface is a protected keyboard/mouse collection. Configuration may use a different USB device (e.g. a separate wireless receiver interface) or no USB protocol at all.');
  else if (!ranked.length) hints.push('No interface could be opened. Close the vendor app (it may hold the device), and on Linux check the hidraw permissions (see README).');
  if (recommendation && !recommendation.knownProtocol) {
    hints.push('No known protocol answered. Capture the vendor app\'s traffic (see "Adding a keyboard") and replay a captured packet here using the recommended report settings.');
  }
  if (recommendation?.knownProtocol === 'Logitech HID++') hints.push('HID++ is recognised but this app has no HID++ driver yet; contributions welcome.');

  return { results, recommendation, hints };
}

/** Starting point for a device spec built from a scan recommendation. */
export function specSkeleton(rec) {
  const d = rec.device;
  return {
    spec: 1,
    name: `${d.productName || 'Keyboard'} (draft)`,
    notes: ['Draft generated by auto-scan. Replace the placeholder packets with captured ones.'],
    match: [{ vendorId: fmtId(d.vendorId), productId: fmtId(d.productId), usagePage: fmtId(rec.collection.usagePage), usage: fmtId(rec.collection.usage) }],
    transport: { ...rec.transport, delayMs: 2, awaitReply: false, replyTimeoutMs: 500 },
    layout: 'ansi-104',
    keyIndex: 'order',
    ledIndex: 'order',
    ledCount: 104,
    lighting: { mode: 'perLed', persistent: false, begin: [], set: '00 {led} {r} {g} {b}', end: [] },
  };
}
