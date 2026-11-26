// Run with: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { decompress } from '../js/lzma.js';
import { render } from '../js/drivers/template.js';
import { parseKle, layoutFromViaDefinition } from '../js/kle.js';
import { builtinLayout } from '../js/layouts.js';
import { byId, fromQmk, BY_CODE } from '../js/keycodes.js';
import { rgbToHsv, hsvToRgb, hexToRgb, rgbToHex } from '../js/color.js';
import { SpecDriver, validateSpec } from '../js/drivers/spec.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (f) => new Uint8Array(fs.readFileSync(path.join(here, 'fixtures', f)));

test('lzma/xz decoder matches python output', () => {
  for (const base of ['def', 'empty1']) {
    const raw = Buffer.from(fixture(`${base}.raw`));
    for (const ext of ['.xz', '-crc32.xz', '.lzma']) {
      assert.deepEqual(Buffer.from(decompress(fixture(base + ext))), raw, base + ext);
    }
  }
});

test('template engine', () => {
  assert.deepEqual([...render('AA {x} {y:le16} {y:be16}', { x: 0x1ff, y: 0x1234 })], [0xaa, 0xff, 0x34, 0x12, 0x12, 0x34]);
  assert.deepEqual([...render('01 02 03 {sum8}')], [1, 2, 3, 6]);
  assert.deepEqual([...render('AA 01 02 {sum8:1}')], [0xaa, 1, 2, 3]);
  assert.deepEqual([...render('F0 0F {xor8}')], [0xf0, 0x0f, 0xff]);
  assert.deepEqual([...render('01 02 {neg8}')], [1, 2, 0xfd]);
  assert.deepEqual([...render('05 {data}', { data: [9, 8] }, 5)], [5, 9, 8, 0, 0]);
  assert.throws(() => render('{nope}'), /not available/);
  assert.throws(() => render('XYZ'), /Bad template token/);
});

test('built-in layouts', () => {
  const full = builtinLayout('ansi-104');
  assert.equal(full.keys.length, 104);
  assert.equal(full.width, 22.5);
  assert.equal(full.height, 6.5);
  assert.equal(builtinLayout('ansi-87').keys.length, 87);
  assert.equal(builtinLayout('ansi-61').keys.length, 61);
  for (const k of full.keys) assert.ok(BY_CODE.has(k.id), `keycode for ${k.id}`);
  const enter = full.keys.find((k) => k.id === 'NumpadEnter');
  assert.deepEqual([enter.x, enter.y, enter.h], [21.5, 4.5, 2]);
});

test('KLE rotation clusters', () => {
  const keys = parseKle([[{ r: 15, rx: 5, ry: 1 }, 'a', 'b'], ['c']]);
  assert.deepEqual(keys.map((k) => [k.x, k.y, k.r]), [[5, 1, 15], [6, 1, 15], [5, 2, 15]]);
});

test('VIA definition layout options', () => {
  const def = { matrix: { rows: 1, cols: 3 }, layouts: { keymap: [['0,0', '0,1\n\n\n0,0', { w: 2 }, '0,1\n\n\n0,1', '0,2']] } };
  const L = layoutFromViaDefinition(def);
  assert.deepEqual(L.keys.map((k) => k.id), ['0,0', '0,1', '0,2']);
  assert.equal(L.keys[1].w, 1);
  const alt = layoutFromViaDefinition(def, { 0: 1 });
  assert.equal(alt.keys.find((k) => k.id === '0,1').w, 2);
});

test('keycodes', () => {
  assert.equal(byId('KC_A').qmk, 0x04);
  assert.equal(fromQmk(0x0104).label, 'C(A)');
  assert.equal(fromQmk(0x5222, { MO: 0x5220 }).id, 'MO(2)');
  assert.equal(fromQmk(0x7abc).id, 'RAW_7ABC');
  assert.equal(byId('RAW_00FF').qmk, 0xff);
});

test('colour conversions', () => {
  for (const hex of ['#ff0000', '#00ff00', '#0000ff', '#ffffff', '#000000', '#7cf0c4']) {
    const rgb = hexToRgb(hex);
    const back = hsvToRgb(rgbToHsv(rgb));
    for (const ch of ['r', 'g', 'b']) assert.ok(Math.abs(back[ch] - rgb[ch]) <= 4, `${hex} ${ch}`);
  }
  assert.equal(rgbToHex({ r: 1, g: 2, b: 255 }), '#0102ff');
});

function fakeDevice(collections) {
  const sent = [];
  return {
    sent,
    opened: false,
    vendorId: 0x1234,
    productId: 0x5678,
    productName: 'Fake',
    collections,
    async open() { this.opened = true; },
    async close() { this.opened = false; },
    addEventListener() {},
    removeEventListener() {},
    async sendReport(id, data) { sent.push(['out', id, [...data]]); },
    async sendFeatureReport(id, data) { sent.push(['feat', id, [...data]]); },
  };
}

test('spec driver renders packets from the template spec', async () => {
  const spec = JSON.parse(fs.readFileSync(path.join(here, '..', 'specs', 'TEMPLATE.json'), 'utf8'));
  assert.deepEqual(validateSpec(spec), []);
  spec.match = [{ vendorId: '0x1234', productId: '0x5678', usagePage: '0xFF00' }];
  spec.transport.delayMs = 0;
  const dev = fakeDevice([{ usagePage: 0xff00, usage: 1, inputReports: [], outputReports: [{ reportId: 0 }], featureReports: [] }]);
  assert.equal(SpecDriver.match([dev], { specs: [spec] }), 50);

  const d = new SpecDriver({ devices: [dev], specs: [spec] });
  await d.connect();
  assert.equal(d.layout.keys.length, 87);

  await d.setKey(0, 'KeyA', 'KC_B');
  const keyA = d.keyIndex.get('KeyA');
  const setPkt = dev.sent[1][2];
  assert.deepEqual(setPkt.slice(0, 7), [0xaa, 0x11, 0, keyA, 0, 0x05, (0xaa + 0x11 + keyA + 0x05) & 0xff]);
  assert.equal(setPkt.length, 64);

  dev.sent.length = 0;
  await d.setColors(new Map([['Escape', { r: 1, g: 2, b: 3 }]]));
  // begin + ceil(87*3/56)=5 chunks + end
  assert.equal(dev.sent.length, 7);
  assert.deepEqual(dev.sent[1][2].slice(0, 9), [0xaa, 0x21, 0, 0, 0, 56, 1, 2, 3]);
  const last = dev.sent[5][2];
  assert.deepEqual(last.slice(0, 6), [0xaa, 0x21, 4, 224, 0, 87 * 3 - 224]);
});
