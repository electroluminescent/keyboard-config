import { webHidSupported, HidChannel, hex, parseHex, fmtId } from './hid.js';
import { KEYCODES, GROUPS, byId, BY_CODE, rawEntry, defaultForCode } from './keycodes.js';
import { hexToRgb, rgbToHex, hsvToRgb, mix, contrastText } from './color.js';
import { pickDriver, DemoDriver } from './drivers/registry.js';
import { SpecDriver, validateSpec, specMatchesDevice } from './drivers/spec.js';
import { scanDevices, describeInterface, usableReports, specSkeleton } from './scan.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

const state = {
  devices: [],
  driver: null,
  tab: 'keymap',
  layer: 0,
  keymaps: {}, // layer -> { keyId: keycodeId }
  changed: new Set(), // `${layer}:${keyId}` edited this session
  colors: new Map(), // keyId -> {r,g,b}
  underglow: { r: 0, g: 0, b: 0 },
  selection: new Set(),
  tool: 'select',
  kcGroup: 'Letters',
  listening: false,
  deviceKey: null,
  labDevice: null,
  labChannels: new Map(),
  specs: [],
};
const keyEls = new Map();

// ---------------------------------------------------------------- utilities

let toastTimer;
function toast(msg, isError = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('err', isError);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), isError ? 6000 : 2600);
  if (isError) logLine('err', msg);
}

let busyCount = 0;
function busy(on) {
  busyCount += on ? 1 : -1;
  document.body.classList.toggle('busy', busyCount > 0);
}

async function guarded(fn, failMsg = 'Something went wrong') {
  busy(true);
  try {
    return await fn();
  } catch (e) {
    console.error(e);
    toast(`${failMsg}: ${e.message || e}`, true);
    return undefined;
  } finally {
    busy(false);
  }
}

const store = {
  get(key, fallback) {
    try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
  },
  set(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch { /* storage unavailable */ }
  },
};

function download(name, obj) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const readJsonFile = (file) => file.text().then((t) => JSON.parse(t));

// ---------------------------------------------------------------- traffic log

const LOG_MAX = 1500;
function logLine(kind, text) {
  if ($('#log-pause').checked && kind !== 'err') return;
  const log = $('#log');
  const span = document.createElement('span');
  span.className = kind;
  const ts = new Date().toISOString().slice(11, 23);
  span.textContent = `${ts}  ${text}\n`;
  log.append(span);
  while (log.childNodes.length > LOG_MAX) log.firstChild.remove();
  log.scrollTop = log.scrollHeight;
}

function hidLog(dir, reportId, bytes) {
  const tag = { in: 'IN  ', out: 'OUT ', 'feat-out': 'FOUT', 'feat-in': 'FIN ', sim: 'SIM ' }[dir] || dir;
  const kind = dir === 'sim' ? 'sim' : dir.endsWith('in') ? 'in' : 'out';
  logLine(kind, `${tag} #${reportId}  ${hex(bytes)}`);
}

// ---------------------------------------------------------------- connection

async function loadSpecs() {
  const local = store.get('kc.specs', []);
  let bundled = [];
  try {
    const idx = await (await fetch('specs/index.json')).json();
    bundled = await Promise.all(idx.map((f) => fetch(`specs/${f}`).then((r) => r.json())));
  } catch { /* offline or no bundled specs */ }
  const byName = new Map();
  for (const s of [...bundled, ...local]) byName.set(s.name, s);
  state.specs = [...byName.values()];
}

async function connect() {
  if (!webHidSupported()) {
    toast('This browser has no WebHID. Use Chrome, Edge or Opera on desktop.', true);
    return;
  }
  let devices;
  try {
    devices = await navigator.hid.requestDevice({ filters: [] });
  } catch (e) {
    toast(`Device picker failed: ${e.message}`, true);
    return;
  }
  if (!devices.length) return;
  await openDevices(devices);
}

async function openDevices(devices) {
  await disconnect(true);
  state.devices = devices;
  const ctx = { devices, log: hidLog, specs: state.specs };
  const D = pickDriver(devices, ctx);
  if (!D) {
    showUnsupported();
    return;
  }
  await startDriver(new D(ctx));
}

async function startDemo() {
  await disconnect(true);
  state.devices = [];
  await startDriver(new DemoDriver({ log: hidLog }));
}

async function startDriver(driver) {
  busy(true);
  try {
    await driver.connect();
  } catch (e) {
    busy(false);
    console.error(e);
    try { await driver.disconnect(); } catch { /* ignore */ }
    toast(`Couldn't talk to the keyboard: ${e.message}`, true);
    if (state.devices.length) showUnsupported(e.message);
    return;
  }
  state.driver = driver;
  const d0 = state.devices[0];
  state.deviceKey = d0 ? `${fmtId(d0.vendorId)}:${fmtId(d0.productId)}` : 'demo';
  state.layer = 0;
  state.keymaps = {};
  state.changed.clear();
  state.selection.clear();
  restoreColors();
  showWorkspace();
  busy(false);
  await afterLayoutReady();
}

/** Runs once the driver has a layout (immediately, or after loading a definition). */
async function afterLayoutReady() {
  const d = state.driver;
  renderSidebar();
  renderTabs();
  renderLayers();
  renderBoard();
  renderPicker();
  renderLightingPanel();
  if (d.layout && d.caps.keymap) await loadKeymap(0);
  else if (d.layout) state.keymaps[0] = defaultKeymap();
  updateKeys();
  if (d.caps.effects) {
    const eff = await guarded(() => d.getEffect(), 'Reading lighting state failed');
    if (eff) {
      $('#effect').value = String(eff.effect);
      if (eff.speed != null) $('#speed').value = eff.speed;
      if (eff.brightness != null) $('#brightness').value = eff.brightness;
    }
  }
  if (d.layout && d.caps.perKeyLighting && !d.caps.persistentColors && $('#opt-reapply').checked && store.get(colorKey(), null)) {
    await guarded(() => d.setColors(colorFrame()), 'Re-applying colours failed');
  }
}

async function disconnect(silent = false) {
  const d = state.driver;
  state.driver = null;
  if (d) { try { await d.disconnect(); } catch { /* ignore */ } }
  for (const ch of state.labChannels.values()) { try { await ch.close(); } catch { /* ignore */ } }
  state.labChannels.clear();
  state.devices = [];
  state.labDevice = null;
  state.listening = false;
  $('#scan-result').replaceChildren();
  $('#scan-status').textContent = '';
  if (!silent) showWelcome();
}

function showWelcome() {
  $('#welcome').hidden = false;
  $('#workspace').hidden = true;
  $('#btn-disconnect').hidden = true;
  $('#device-pill').hidden = true;
  $('#btn-connect').textContent = 'Connect keyboard';
  renderRecent();
}

function showWorkspace() {
  $('#welcome').hidden = true;
  $('#workspace').hidden = false;
  $('#btn-disconnect').hidden = false;
  $('#btn-connect').textContent = 'Connect another';
  const pill = $('#device-pill');
  pill.hidden = false;
  pill.textContent = state.driver ? state.driver.info.name : (state.devices[0]?.productName || 'HID device');
  renderIfaces();
}

function showUnsupported(reason) {
  state.driver = null;
  showWorkspace();
  const d = state.devices[0];
  $('#dev-name').textContent = d?.productName || 'Unknown device';
  setDetails([
    ['Vendor ID', d ? fmtId(d.vendorId) : '–'],
    ['Product ID', d ? fmtId(d.productId) : '–'],
    ['Interfaces', String(state.devices.length)],
  ]);
  setNotes([
    reason ? `Driver error: ${reason}` : 'No driver recognises this keyboard yet.',
    'Use the Protocol Lab to inspect its interfaces and test packets, then describe the protocol in a device spec (see "Adding a keyboard" in the docs).',
  ]);
  $('#definition-panel').hidden = true;
  renderTabs();
  switchTab('lab');
  runScan();
}

// ---------------------------------------------------------------- sidebar

function setDetails(pairs) {
  const dl = $('#dev-details');
  dl.replaceChildren();
  for (const [k, v] of pairs) {
    const dt = document.createElement('dt'); dt.textContent = k;
    const dd = document.createElement('dd'); dd.textContent = v;
    dl.append(dt, dd);
  }
}

function setNotes(notes) {
  const ul = $('#dev-notes');
  ul.replaceChildren(...notes.map((n) => { const li = document.createElement('li'); li.textContent = n; return li; }));
}

function renderSidebar() {
  const d = state.driver;
  $('#dev-name').textContent = d.info.name;
  $('#device-pill').textContent = d.info.name;
  const dev = state.devices[0];
  setDetails([
    ...(dev ? [['USB ID', `${fmtId(dev.vendorId)}:${fmtId(dev.productId)}`]] : []),
    ['Driver', d.constructor.label],
    ...d.info.details,
  ]);
  setNotes(d.caps.notes || []);
  $('#definition-panel').hidden = !d.needsDefinition;
}

// ---------------------------------------------------------------- tabs & layers

function renderTabs() {
  const d = state.driver;
  const enabled = {
    keymap: !!(d && d.caps.keymap),
    lighting: !!(d && (d.caps.perKeyLighting || d.caps.effects)),
    lab: true,
  };
  for (const b of $$('.tab')) b.disabled = !enabled[b.dataset.tab];
  if (!enabled[state.tab]) switchTab(Object.keys(enabled).find((t) => enabled[t]));
  else switchTab(state.tab);
}

function switchTab(tab) {
  state.tab = tab;
  for (const b of $$('.tab')) b.classList.toggle('active', b.dataset.tab === tab);
  $('#panel-keymap').hidden = tab !== 'keymap';
  $('#panel-lighting').hidden = tab !== 'lighting';
  $('#panel-lab').hidden = tab !== 'lab';
  $('#board-area').hidden = tab === 'lab' || !state.driver;
  $('#layer-group').hidden = tab !== 'keymap' || !state.driver || state.driver.caps.layers < 2;
  $('#tool-group').hidden = tab !== 'lighting';
  $('#keyboard').classList.toggle('lighting', tab === 'lighting');
  if (tab === 'lab') renderIfaces();
  updateKeys();
}

function renderLayers() {
  const box = $('#layers');
  box.replaceChildren();
  const n = state.driver.caps.layers || 1;
  for (let i = 0; i < n; i++) {
    const b = document.createElement('button');
    b.textContent = String(i);
    b.classList.toggle('active', i === state.layer);
    b.addEventListener('click', async () => {
      state.layer = i;
      for (const x of box.children) x.classList.toggle('active', x === b);
      if (!state.keymaps[i]) await loadKeymap(i);
      updateKeys();
    });
    box.append(b);
  }
}

function defaultKeymap() {
  const map = {};
  for (const k of state.driver.layout.keys) map[k.id] = defaultForCode(k.id)?.id || 'KC_NO';
  return map;
}

async function loadKeymap(layer) {
  const d = state.driver;
  if (!d.caps.readKeymap) {
    state.keymaps[layer] = layer === 0 ? defaultKeymap() : {};
    return;
  }
  const map = await guarded(() => d.readKeymap(layer), 'Reading keymap failed');
  state.keymaps[layer] = map || {};
}

// ---------------------------------------------------------------- board

function renderBoard() {
  const kb = $('#keyboard');
  kb.replaceChildren();
  keyEls.clear();
  const L = state.driver?.layout;
  if (!L) {
    kb.style.width = '';
    kb.style.height = '';
    const p = document.createElement('div');
    p.className = 'board-empty';
    p.textContent = state.driver?.needsDefinition
      ? 'Load the keyboard definition (left) to see its keys.'
      : 'No layout available.';
    kb.append(p);
    return;
  }
  const wrap = $('#board-wrap');
  const avail = Math.max(300, wrap.clientWidth - 40);
  const u = Math.max(26, Math.min(58, Math.floor(avail / L.width)));
  kb.style.setProperty('--u', `${u}px`);
  kb.style.width = `${L.width * u}px`;
  kb.style.height = `${L.height * u}px`;
  for (const k of L.keys) {
    const el = document.createElement('div');
    el.className = 'key';
    el.dataset.id = k.id;
    el.style.left = `${k.x * u}px`;
    el.style.top = `${k.y * u}px`;
    el.style.width = `${k.w * u}px`;
    el.style.height = `${k.h * u}px`;
    if (k.r) {
      el.style.transformOrigin = `${(k.rx - k.x) * u}px ${(k.ry - k.y) * u}px`;
      el.style.transform = `rotate(${k.r}deg)`;
    }
    const cap = document.createElement('div');
    cap.className = 'cap';
    el.append(cap);
    kb.append(el);
    keyEls.set(k.id, el);
  }
  updateKeys();
}

function keycodeFor(keyId, layer = state.layer) {
  const id = state.keymaps[layer]?.[keyId];
  if (id) return byId(id);
  return layer === 0 ? defaultForCode(keyId) : null;
}

function updateKeys() {
  const d = state.driver;
  if (!d?.layout) return;
  const lighting = state.tab === 'lighting';
  const lit = lighting && d.litKeys ? d.litKeys() : null;
  for (const [id, el] of keyEls) {
    const kc = keycodeFor(id, lighting ? 0 : state.layer);
    const cap = el.firstChild;
    cap.replaceChildren();
    if (kc?.shifted && !lighting) {
      const s = document.createElement('span'); s.className = 'shift'; s.textContent = kc.shifted;
      cap.append(s);
    }
    const main = document.createElement('span');
    main.textContent = kc ? kc.label : '';
    cap.append(main);
    el.title = `${id}${kc ? ` → ${kc.id}` : ''}`;
    el.classList.toggle('selected', state.selection.has(id));
    el.classList.toggle('trans', !lighting && kc?.id === 'KC_TRANSPARENT');
    el.classList.toggle('changed', !lighting && state.changed.has(`${state.layer}:${id}`));
    const noLight = lighting && lit && !lit.has(id);
    el.classList.toggle('nolight', !!noLight);
    if (lighting && !noLight) {
      const c = state.colors.get(id) || { r: 0, g: 0, b: 0 };
      const isOff = c.r + c.g + c.b === 0;
      el.classList.toggle('lit', !isOff);
      cap.style.background = isOff ? '' : `linear-gradient(180deg, ${rgbToHex(mix(c, { r: 255, g: 255, b: 255 }, 0.18))}, ${rgbToHex(c)})`;
      cap.style.color = isOff ? '' : contrastText(c);
      el.style.boxShadow = isOff || state.selection.has(id) ? '' : `0 0 ${10}px ${rgbToHex(c)}66`;
    } else {
      el.classList.remove('lit');
      cap.style.background = '';
      cap.style.color = '';
      el.style.boxShadow = '';
    }
  }
  $('#sel-count').textContent = `${state.selection.size} selected`;
}

function setSelection(ids) {
  state.selection = new Set(ids);
  updateKeys();
}

function quickSelect(kind) {
  const keys = state.driver?.layout?.keys || [];
  if (kind === 'all') return setSelection(keys.map((k) => k.id));
  if (kind === 'none') return setSelection([]);
  if (kind === 'invert') return setSelection(keys.map((k) => k.id).filter((id) => !state.selection.has(id)));
  return setSelection(keys.filter((k) => keycodeFor(k.id, 0)?.group === kind || (kind === 'Navigation' && keycodeFor(k.id, 0)?.group === 'Navigation')).map((k) => k.id));
}

function setupBoardPointer() {
  const wrap = $('#board-wrap');
  const rectEl = $('#select-rect');
  let drag = null;

  const tool = () => (state.tab === 'lighting' && state.driver?.caps.perKeyLighting ? state.tool : 'select');

  wrap.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !state.driver?.layout) return;
    const keyEl = e.target.closest('.key');
    const t = tool();
    if (t === 'pick') {
      if (keyEl) pickColorFrom(keyEl.dataset.id);
      return;
    }
    wrap.setPointerCapture(e.pointerId);
    if (t === 'paint') {
      drag = { mode: 'paint', painted: new Set() };
      if (keyEl) paintOne(keyEl.dataset.id, drag.painted);
      return;
    }
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    const base = new Set(additive ? state.selection : []);
    if (keyEl) {
      const id = keyEl.dataset.id;
      if (additive && base.has(id)) base.delete(id); else base.add(id);
      setSelection(base);
    }
    drag = { mode: 'rect', x0: e.clientX, y0: e.clientY, base, moved: false, onKey: !!keyEl, additive };
  });

  wrap.addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (drag.mode === 'paint') {
      const el = document.elementFromPoint(e.clientX, e.clientY)?.closest('.key');
      if (el) paintOne(el.dataset.id, drag.painted);
      return;
    }
    const dx = e.clientX - drag.x0;
    const dy = e.clientY - drag.y0;
    if (!drag.moved && Math.hypot(dx, dy) < 5) return;
    drag.moved = true;
    const x1 = Math.min(drag.x0, e.clientX);
    const x2 = Math.max(drag.x0, e.clientX);
    const y1 = Math.min(drag.y0, e.clientY);
    const y2 = Math.max(drag.y0, e.clientY);
    const wr = wrap.getBoundingClientRect();
    Object.assign(rectEl.style, {
      left: `${x1 - wr.left + wrap.scrollLeft}px`, top: `${y1 - wr.top + wrap.scrollTop}px`,
      width: `${x2 - x1}px`, height: `${y2 - y1}px`,
    });
    rectEl.hidden = false;
    const sel = new Set(drag.base);
    for (const [id, el] of keyEls) {
      const r = el.getBoundingClientRect();
      if (r.right > x1 && r.left < x2 && r.bottom > y1 && r.top < y2) sel.add(id);
    }
    setSelection(sel);
  });

  const end = () => {
    if (!drag) return;
    if (drag.mode === 'paint') {
      if (drag.painted.size) colorsChanged();
    } else if (!drag.moved && !drag.onKey && !drag.additive) {
      setSelection([]);
    }
    rectEl.hidden = true;
    drag = null;
  };
  wrap.addEventListener('pointerup', end);
  wrap.addEventListener('pointercancel', end);
}

// ---------------------------------------------------------------- keymap editing

function renderPicker() {
  const chips = $('#kc-groups');
  chips.replaceChildren();
  for (const g of ['All', ...GROUPS]) {
    const b = document.createElement('button');
    b.className = 'chip';
    b.textContent = g;
    b.classList.toggle('active', g === state.kcGroup);
    b.addEventListener('click', () => {
      state.kcGroup = g;
      $('#kc-search').value = '';
      renderPicker();
    });
    chips.append(b);
  }
  renderPickerGrid();
}

function renderPickerGrid() {
  const grid = $('#kc-grid');
  grid.replaceChildren();
  const d = state.driver;
  if (!d) return;
  const q = $('#kc-search').value.trim().toLowerCase();
  const list = KEYCODES.filter((k) => d.supportsKeycode(k)).filter((k) => (q
    ? k.label.toLowerCase().includes(q) || k.id.toLowerCase().includes(q) || (k.code || '').toLowerCase().includes(q) || (k.title || '').toLowerCase().includes(q)
    : state.kcGroup === 'All' || k.group === state.kcGroup));
  for (const k of list) {
    const b = document.createElement('button');
    b.className = 'kc';
    b.title = k.title || k.id;
    b.textContent = k.label || '∅';
    if (k.id === 'KC_NO') b.textContent = 'None';
    const s = document.createElement('small');
    s.textContent = k.id.replace(/^KC_/, '');
    b.append(s);
    b.addEventListener('click', () => assign(k.id));
    grid.append(b);
  }
  if (!list.length) grid.textContent = 'No matching keycodes.';
}

async function assign(keycodeId) {
  const d = state.driver;
  if (!d?.caps.keymap) return;
  if (!state.selection.size) {
    toast('Select one or more keys on the board first.');
    return;
  }
  const layer = state.layer;
  const ids = [...state.selection];
  const kc = byId(keycodeId);
  const ok = await guarded(async () => {
    for (const id of ids) {
      await d.setKey(layer, id, keycodeId);
      (state.keymaps[layer] ||= {})[id] = keycodeId;
      state.changed.add(`${layer}:${id}`);
    }
    return true;
  }, 'Remapping failed');
  if (!ok) { updateKeys(); return; }
  // Single key: advance to the next key, like VIA, for fast sequential editing.
  if (ids.length === 1) {
    const keys = d.layout.keys;
    const i = keys.findIndex((k) => k.id === ids[0]);
    if (i >= 0 && i + 1 < keys.length) state.selection = new Set([keys[i + 1].id]);
  }
  updateKeys();
  toast(`Assigned ${kc?.label || keycodeId} to ${ids.length} key${ids.length > 1 ? 's' : ''}.`);
}

function setListening(on) {
  state.listening = on;
  const b = $('#kc-listen');
  b.classList.toggle('on', on);
  b.textContent = on ? 'Press a key… (click to cancel)' : 'Assign by key press';
}

// ---------------------------------------------------------------- lighting

const colorKey = () => `kc.colors.${state.deviceKey}`;

function restoreColors() {
  state.colors = new Map();
  const saved = store.get(colorKey(), null);
  if (saved) {
    for (const [k, v] of Object.entries(saved.keys || {})) state.colors.set(k, hexToRgb(v));
    if (saved.underglow) state.underglow = hexToRgb(saved.underglow);
  } else if (state.deviceKey === 'demo') {
    // Pleasant default for the demo board.
    state.pendingDemoRainbow = true;
  }
}

function persistColors() {
  const keys = {};
  for (const [k, v] of state.colors) keys[k] = rgbToHex(v);
  store.set(colorKey(), { keys, underglow: rgbToHex(state.underglow) });
}

function colorFrame() {
  const m = new Map(state.colors);
  m.set('__underglow', state.underglow);
  return m;
}

let pushTimer = null;
let pushing = false;
let pushAgain = false;
function colorsChanged() {
  updateKeys();
  persistColors();
  if ($('#live').checked) {
    clearTimeout(pushTimer);
    pushTimer = setTimeout(pushColors, 60);
  }
}

async function pushColors() {
  const d = state.driver;
  if (!d?.caps.perKeyLighting) return;
  if (pushing) { pushAgain = true; return; }
  pushing = true;
  try {
    await d.setColors(colorFrame());
  } catch (e) {
    toast(`Sending colours failed: ${e.message}`, true);
  } finally {
    pushing = false;
    if (pushAgain) { pushAgain = false; pushColors(); }
  }
}

const currentColor = () => hexToRgb($('#color').value);

function setCurrentColor(hexStr) {
  $('#color').value = hexStr;
  $('#color-hex').value = hexStr;
}

function paintOne(id, painted) {
  if (painted.has(id)) return;
  painted.add(id);
  state.colors.set(id, currentColor());
  updateKeys();
}

function pickColorFrom(id) {
  const c = state.colors.get(id) || { r: 0, g: 0, b: 0 };
  setCurrentColor(rgbToHex(c));
  toast(`Picked ${rgbToHex(c)}`);
}

const TYPE_COLORS = {
  Letters: '#7cf0c4', Numbers: '#5aa9ff', Function: '#ffd166', Modifiers: '#ff6b9a', Navigation: '#b18cff',
  Numpad: '#4fc3f7', Symbols: '#9be7a8', Editing: '#ff9f5a', Media: '#f48fb1', International: '#c5cae9', Special: '#555555', Layers: '#ffffff',
};

function lightingAction(action) {
  const L = state.driver?.layout;
  if (!L) return;
  const all = L.keys.map((k) => k.id);
  const sel = [...state.selection];
  const c = currentColor();
  const off = { r: 0, g: 0, b: 0 };
  const cx = (k) => (k.x + k.w / 2) / L.width;
  switch (action) {
    case 'paint':
      if (!sel.length) { toast('Select keys first, or use the Paint tool.'); return; }
      sel.forEach((id) => state.colors.set(id, c));
      break;
    case 'fill': all.forEach((id) => state.colors.set(id, c)); break;
    case 'off-sel': sel.forEach((id) => state.colors.set(id, off)); break;
    case 'off-all': all.forEach((id) => state.colors.set(id, off)); break;
    case 'rainbow': {
      const target = sel.length ? L.keys.filter((k) => state.selection.has(k.id)) : L.keys;
      target.forEach((k) => state.colors.set(k.id, hsvToRgb({ h: Math.round(cx(k) * 230), s: 255, v: 255 })));
      break;
    }
    case 'gradient': {
      const c2 = hexToRgb($('#color2').value);
      const target = sel.length ? L.keys.filter((k) => state.selection.has(k.id)) : L.keys;
      target.forEach((k) => state.colors.set(k.id, mix(c, c2, cx(k))));
      break;
    }
    case 'random': {
      const target = sel.length ? sel : all;
      target.forEach((id) => state.colors.set(id, hsvToRgb({ h: Math.floor(Math.random() * 256), s: 230, v: 255 })));
      break;
    }
    case 'by-type':
      L.keys.forEach((k) => {
        const g = keycodeFor(k.id, 0)?.group;
        state.colors.set(k.id, hexToRgb(TYPE_COLORS[g] || '#ffffff'));
      });
      break;
    default: return;
  }
  colorsChanged();
}

function renderLightingPanel() {
  const d = state.driver;
  const perKey = !!d.caps.perKeyLighting;
  $('#perkey-unavailable').hidden = perKey;
  $('#perkey-tools').hidden = !perKey;
  $('#effects-unavailable').hidden = !!d.caps.effects;
  $('#effects-tools').hidden = !d.caps.effects;
  $('#save-device').hidden = !d.caps.save;
  const sel = $('#effect');
  sel.replaceChildren(...(d.caps.effects || []).map((e) => {
    const o = document.createElement('option');
    o.value = String(e.id);
    o.textContent = e.name;
    return o;
  }));
  const unmapped = d.ledToKey && d.ledToKey.some((k) => !k);
  $('#underglow-row').hidden = !unmapped;
  $('#underglow').value = rgbToHex(state.underglow);
  $$('#tools button').forEach((b) => { b.disabled = !perKey; });
  if (state.pendingDemoRainbow && d.layout) {
    state.pendingDemoRainbow = false;
    lightingAction('rainbow');
  }
}

// ---------------------------------------------------------------- definition loading (VIA)

async function applyDefinition(def) {
  const d = state.driver;
  await guarded(async () => {
    d.applyDefinition(def);
    toast(`Loaded layout: ${d.layout.keys.length} keys.`);
    await afterLayoutReady();
  }, 'Loading definition failed');
}

// ---------------------------------------------------------------- profiles

function exportProfile() {
  const d = state.driver;
  if (!d) return;
  const colors = {};
  for (const [k, v] of state.colors) colors[k] = rgbToHex(v);
  const dev = state.devices[0];
  download(`${(d.info.name || 'keyboard').replace(/[^\w.-]+/g, '_')}.profile.json`, {
    app: 'keyboard-config',
    version: 1,
    device: { name: d.info.name, vendorId: dev ? fmtId(dev.vendorId) : null, productId: dev ? fmtId(dev.productId) : null, driver: d.constructor.id },
    keymaps: state.keymaps,
    colors,
    underglow: rgbToHex(state.underglow),
    effect: { effect: +$('#effect').value || 0, speed: +$('#speed').value, brightness: +$('#brightness').value, color: $('#color').value },
  });
}

async function importProfile(p) {
  const d = state.driver;
  if (!d) return;
  if (p.app !== 'keyboard-config') throw new Error('Not a Keyboard Config profile.');
  const known = new Set(d.layout?.keys.map((k) => k.id) || []);
  if (p.colors) {
    for (const [k, v] of Object.entries(p.colors)) if (known.has(k)) state.colors.set(k, hexToRgb(v));
    if (p.underglow) state.underglow = hexToRgb(p.underglow);
    colorsChanged();
  }
  if (p.keymaps && d.caps.keymap) {
    const edits = [];
    for (const [layer, map] of Object.entries(p.keymaps)) {
      if (+layer >= d.caps.layers) continue;
      for (const [k, kc] of Object.entries(map)) {
        if (known.has(k) && state.keymaps[layer]?.[k] !== kc && byId(kc) && d.supportsKeycode(byId(kc))) edits.push([+layer, k, kc]);
      }
    }
    if (edits.length && window.confirm(`Write ${edits.length} key change(s) to the keyboard?`)) {
      await guarded(async () => {
        for (const [layer, k, kc] of edits) {
          await d.setKey(layer, k, kc);
          (state.keymaps[layer] ||= {})[k] = kc;
          state.changed.add(`${layer}:${k}`);
        }
      }, 'Writing keymap failed');
    }
  }
  updateKeys();
  toast('Profile imported.');
}

// ---------------------------------------------------------------- protocol lab

function reportsText(list) {
  return list.map((r) => `${r.id} (${r.len} B)`).join(', ');
}

function renderIfaces() {
  const box = $('#lab-ifaces');
  box.replaceChildren();
  if (!state.devices.length) {
    box.innerHTML = '<p class="muted small">Connect a real keyboard to list its interfaces.</p>';
    return;
  }
  if (!state.labDevice || !state.devices.includes(state.labDevice)) {
    state.labDevice = state.devices.find((d) => describeInterface(d).some((c) => c.vendor && !c.protected))
      || state.devices.find((d) => describeInterface(d).some((c) => !c.protected)) || state.devices[0];
    fillLabFromDevice(state.labDevice);
  }
  state.devices.forEach((dev, i) => {
    const cols = describeInterface(dev);
    const vendor = cols.some((c) => c.vendor);
    const allProtected = cols.every((c) => c.protected);
    const lab = document.createElement('label');
    lab.className = `iface${vendor ? ' vendor' : ''}${allProtected ? ' blocked' : ''}`;
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'iface';
    radio.checked = dev === state.labDevice;
    radio.addEventListener('change', () => { state.labDevice = dev; fillLabFromDevice(dev); });
    const text = document.createElement('div');
    const head = document.createElement('div');
    const strong = document.createElement('strong');
    strong.textContent = `Interface ${i + 1}`;
    head.append(strong);
    if (vendor) head.insertAdjacentHTML('beforeend', ' · <span style="color:var(--accent)">vendor-defined</span>');
    if (allProtected) head.insertAdjacentHTML('beforeend', ' · <span style="color:var(--err)">blocked by browser</span>');
    text.append(head);
    for (const c of cols) {
      const line = document.createElement('div');
      line.className = 'meta';
      const reports = [
        c.input.length ? `in ${reportsText(c.input)}` : '',
        c.output.length ? `out ${reportsText(c.output)}` : '',
        c.feature.length ? `feat ${reportsText(c.feature)}` : '',
      ].filter(Boolean).join(' · ');
      const code = document.createElement('code');
      code.textContent = `${fmtId(c.usagePage)}/${fmtId(c.usage)}`;
      line.append(code, ` ${c.protected ? '(keyboard/mouse input, protected)' : reports || 'no reports'}`);
      text.append(line);
    }
    lab.append(radio, text);
    box.append(lab);
  });
}

/** Pre-fill the send form with the interface's first usable report. */
function fillLabFromDevice(dev, prefer) {
  if (!dev) return;
  const out = usableReports(dev, 'output');
  const feat = usableReports(dev, 'feature');
  const pick = prefer || (out.length ? { type: 'output', reportId: out[0].id } : feat.length ? { type: 'feature', reportId: feat[0].id } : null);
  if (!pick) return;
  $('#lab-type').value = pick.type;
  $('#lab-id').value = pick.reportId;
  $('#lab-len').value = '';
}

async function labChannel() {
  const dev = state.labDevice;
  if (!dev) throw new Error('Connect a device and pick an interface first.');
  if (state.driver?.ch?.device === dev) return state.driver.ch;
  if (!state.labChannels.has(dev)) {
    const ch = new HidChannel(dev, { log: hidLog });
    await ch.open();
    state.labChannels.set(dev, ch);
  }
  return state.labChannels.get(dev);
}

/** Validate the send form against the report descriptor; returns { type, id, bytes }. */
function labPacket(forRead = false) {
  const dev = state.labDevice;
  if (!dev) throw new Error('Connect a device and pick an interface first.');
  const type = forRead ? 'feature' : $('#lab-type').value;
  const id = +$('#lab-id').value || 0;
  const valid = usableReports(dev, type);
  const label = type === 'feature' ? 'feature' : 'output';
  if (!valid.length) {
    const other = usableReports(dev, type === 'feature' ? 'output' : 'feature');
    throw new Error(`This interface has no usable ${label} reports${other.length ? ` (it has ${type === 'feature' ? 'output' : 'feature'} reports: ${reportsText(other)})` : ''}. Pick another interface or run Auto-scan.`);
  }
  const rep = valid.find((r) => r.id === id);
  if (!rep) throw new Error(`Report ID ${id} isn't ${type === 'feature' ? 'a feature' : 'an output'} report on this interface. Valid: ${reportsText(valid)}.`);
  if (forRead) return { type, id, bytes: null };
  const data = parseHex($('#lab-data').value);
  if (!data.length) throw new Error('Enter the packet bytes (hex), without the report ID.');
  const override = +$('#lab-len').value || 0;
  const len = override || rep.len;
  if (data.length > len) throw new Error(`Packet is ${data.length} bytes but report ${id} is ${len} bytes long.`);
  const bytes = new Uint8Array(len);
  bytes.set(data);
  return { type, id, bytes };
}

async function labSend() {
  await guarded(async () => {
    const { type, id, bytes } = labPacket();
    const ch = await labChannel();
    if (type === 'feature') await ch.exclusive(() => ch.sendFeature(id, bytes));
    else await ch.exclusive(() => ch.sendOutput(id, bytes));
  }, 'Send failed');
}

async function labReadFeature() {
  await guarded(async () => {
    const { id } = labPacket(true);
    const ch = await labChannel();
    await ch.exclusive(() => ch.receiveFeature(id));
  }, 'Read failed');
}

// ---------------------------------------------------------------- auto-scan

let lastScan = null;

async function runScan() {
  if (!state.devices.length) { toast('Connect a keyboard first.'); return; }
  const status = $('#scan-status');
  const btn = $('#scan-run');
  btn.disabled = true;
  $('#scan-result').replaceChildren();
  busy(true);
  try {
    // Release lab channels so the scan owns the interfaces; reuse a driver's open channel.
    for (const ch of state.labChannels.values()) { try { await ch.close(); } catch { /* ignore */ } }
    state.labChannels.clear();
    logLine('sim', '--- auto-scan start ---');
    lastScan = await scanDevices(state.devices, {
      log: hidLog,
      getChannel: (dev) => (state.driver?.ch?.device === dev ? state.driver.ch : null),
      onProgress: (m) => { status.textContent = m; },
    });
    logLine('sim', '--- auto-scan done ---');
    status.textContent = `Scanned ${state.devices.length} interface(s).`;
    renderScan(lastScan);
  } catch (e) {
    status.textContent = '';
    toast(`Scan failed: ${e.message}`, true);
  } finally {
    btn.disabled = false;
    busy(false);
  }
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function renderScan(scan) {
  const box = $('#scan-result');
  box.replaceChildren();
  const rec = scan.recommendation;

  const recBox = el('div', `scan-rec${rec ? '' : ' none'}`);
  if (rec) {
    const t = rec.transport;
    recBox.append(el('div', 'scan-title', rec.knownProtocol ? `Detected: ${rec.knownProtocol}` : 'Best candidate for configuration traffic'));
    const p = el('div');
    p.textContent = t
      ? `Interface ${rec.result.index + 1} (${fmtId(rec.collection.usagePage)}/${fmtId(rec.collection.usage)}) · ${t.type} report ID ${t.reportId} · ${t.length} bytes (excluding the report ID)`
      : `Interface ${rec.result.index + 1}, but it declares no output or feature reports.`;
    recBox.append(p);
    const row = el('div', 'row wrap');
    if (t) {
      const use = el('button', 'btn small primary', 'Use these settings');
      use.addEventListener('click', () => {
        state.labDevice = rec.device;
        renderIfaces();
        fillLabFromDevice(rec.device, t);
        toast('Send form set to the recommended report.');
      });
      const draft = el('button', 'btn small', 'Start a spec from this');
      draft.addEventListener('click', () => {
        $('#spec-text').value = JSON.stringify(specSkeleton(rec), null, 2);
        $('#spec-text').scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
      row.append(use, draft);
    }
    if (rec.knownProtocol && /VIA|Vial/.test(rec.knownProtocol) && state.driver?.constructor.id !== 'via') {
      const reconnect = el('button', 'btn small', 'Connect with the QMK driver');
      reconnect.addEventListener('click', () => openDevices(state.devices));
      row.append(reconnect);
    }
    recBox.append(row);
  } else {
    recBox.append(el('div', 'scan-title', 'No usable interface found'));
  }
  box.append(recBox);

  if (scan.hints.length) {
    const ul = el('ul', 'notes');
    scan.hints.forEach((h) => ul.append(el('li', null, h)));
    box.append(ul);
  }

  const table = el('div', 'scan-ifaces');
  for (const r of scan.results) {
    const card = el('div', `scan-iface${r === rec?.result ? ' best' : ''}`);
    const status = !r.usable ? ['blocked', 'Blocked by browser']
      : r.openError ? ['blocked', `Open failed: ${r.openError}`]
        : r.score >= 100 ? ['good', 'Known protocol'] : r.score >= 40 ? ['ok', 'Candidate'] : ['meh', 'Unlikely'];
    const head = el('div', 'row between');
    head.append(el('strong', null, `Interface ${r.index + 1}`), el('span', `badge ${status[0]}`, status[1]));
    card.append(head);
    for (const c of r.cols) {
      const line = el('div', 'meta');
      const parts = c.protected ? ['protected input'] : [
        c.output.length && `out ${reportsText(c.output)}`,
        c.feature.length && `feat ${reportsText(c.feature)}`,
        c.input.length && `in ${reportsText(c.input)}`,
      ].filter(Boolean);
      const code = el('code', null, `${fmtId(c.usagePage)}/${fmtId(c.usage)}`);
      line.append(code, ` ${parts.join(' · ') || 'no reports'}`);
      card.append(line);
    }
    for (const f of r.featureReads) {
      card.append(el('div', `meta ${f.ok ? '' : 'bad'}`, f.ok ? `feature ${f.id} read: ${f.len} B  ${hex(f.sample)}${f.len > 16 ? ' …' : ''}` : `feature ${f.id} read failed: ${f.error}`));
    }
    for (const u of r.unsolicited.values()) {
      card.append(el('div', 'meta', `unsolicited input ${u.id}: ${u.count}× ${u.len} B  ${hex(u.sample)}`));
    }
    for (const pr of r.probes) {
      card.append(el('div', `meta ${pr.ok ? 'goodtxt' : ''}`, `${pr.name}: ${pr.ok ? '✓' : '✗'} ${pr.detail}`));
    }
    if (r.reasons.length && r.usable && !r.openError) card.append(el('div', 'meta', `Why: ${r.reasons.join(', ')}`));
    table.append(card);
  }
  box.append(table);
}

async function useSpecText() {
  const msg = $('#spec-msg');
  let spec;
  try {
    spec = JSON.parse($('#spec-text').value);
  } catch (e) {
    msg.textContent = `Invalid JSON: ${e.message}`;
    return;
  }
  const errors = validateSpec(spec);
  if (errors.length) { msg.textContent = errors.join(' '); return; }
  const local = store.get('kc.specs', []).filter((s) => s.name !== spec.name);
  local.push(spec);
  store.set('kc.specs', local);
  await loadSpecs();
  if (!state.devices.length) {
    msg.textContent = 'Spec saved. Connect the keyboard to use it.';
    return;
  }
  const matches = state.devices.some((d) => specMatchesDevice(spec, d));
  msg.textContent = matches ? 'Connecting…' : 'Spec does not match this device; forcing it onto the selected interface.';
  const devices = state.devices;
  const forceDevice = state.labDevice;
  if (state.driver) { try { await state.driver.disconnect(); } catch { /* ignore */ } state.driver = null; }
  for (const ch of state.labChannels.values()) { try { await ch.close(); } catch { /* ignore */ } }
  state.labChannels.clear();
  state.devices = devices;
  await startDriver(new SpecDriver({ devices, log: hidLog, spec, forceDevice }));
  if (state.driver) msg.textContent = `Connected with "${spec.name}".`;
}

// ---------------------------------------------------------------- recent devices

async function renderRecent() {
  const box = $('#recent');
  if (!webHidSupported()) return;
  const devs = await navigator.hid.getDevices();
  const groups = new Map();
  for (const d of devs) {
    const key = `${d.vendorId}:${d.productId}:${d.productName}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(d);
  }
  box.replaceChildren();
  if (!groups.size) { box.hidden = true; return; }
  box.hidden = false;
  box.append('Previously allowed: ');
  for (const list of groups.values()) {
    const b = document.createElement('button');
    b.className = 'btn small';
    b.textContent = list[0].productName || `${fmtId(list[0].vendorId)}:${fmtId(list[0].productId)}`;
    b.addEventListener('click', () => openDevices(list));
    box.append(b);
  }
}

// ---------------------------------------------------------------- wiring

function wire() {
  $('#btn-connect').addEventListener('click', connect);
  $('#btn-demo').addEventListener('click', startDemo);
  $('#btn-disconnect').addEventListener('click', () => disconnect());
  $$('[data-action=connect]').forEach((b) => b.addEventListener('click', connect));
  $$('[data-action=demo]').forEach((b) => b.addEventListener('click', startDemo));

  $$('.tab').forEach((b) => b.addEventListener('click', () => !b.disabled && switchTab(b.dataset.tab)));
  $('#select-by').addEventListener('change', (e) => {
    if (e.target.value) quickSelect(e.target.value);
    e.target.value = '';
  });
  $$('#tools button').forEach((b) => b.addEventListener('click', () => {
    state.tool = b.dataset.tool;
    $$('#tools button').forEach((x) => x.classList.toggle('active', x === b));
  }));

  // keymap
  $('#kc-search').addEventListener('input', renderPickerGrid);
  $('#kc-listen').addEventListener('click', () => setListening(!state.listening));
  $('#kc-raw-apply').addEventListener('click', () => {
    const v = parseInt($('#kc-raw').value.replace(/^0x/i, ''), 16);
    if (Number.isNaN(v) || v < 0 || v > 0xffff) { toast('Enter a hex keycode between 0x0000 and 0xFFFF.', true); return; }
    assign(rawEntry(v).id);
  });
  window.addEventListener('keydown', (e) => {
    if (state.listening) {
      e.preventDefault();
      e.stopPropagation();
      const kc = BY_CODE.get(e.code);
      setListening(false);
      if (kc) assign(kc.id);
      else toast(`"${e.code || e.key}" has no keycode mapping.`, true);
      return;
    }
    const inField = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
    if (inField || !state.driver?.layout || state.tab === 'lab') return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); quickSelect('all'); }
    if (e.key === 'Escape') quickSelect('none');
  }, true);

  // lighting
  $('#color').addEventListener('input', (e) => { $('#color-hex').value = e.target.value; });
  $('#color-hex').addEventListener('change', (e) => {
    try { setCurrentColor(rgbToHex(hexToRgb(e.target.value))); } catch { toast('Use a #rrggbb colour.', true); }
  });
  const swatches = ['#ffffff', '#ff3b3b', '#ff9f1a', '#ffd166', '#7cf0c4', '#2ee66b', '#5aa9ff', '#3b5bff', '#b18cff', '#ff6b9a'];
  $('#swatches').replaceChildren(...swatches.map((s) => {
    const b = document.createElement('button');
    b.className = 'swatch';
    b.style.background = s;
    b.title = s;
    b.addEventListener('click', () => setCurrentColor(s));
    return b;
  }));
  $$('[data-light]').forEach((b) => b.addEventListener('click', () => lightingAction(b.dataset.light)));
  $('#underglow').addEventListener('input', (e) => { state.underglow = hexToRgb(e.target.value); colorsChanged(); });
  $('#send-colors').addEventListener('click', () => guarded(() => state.driver.setColors(colorFrame()), 'Sending colours failed').then(() => toast('Colours sent.')));
  $('#apply-effect').addEventListener('click', () => guarded(async () => {
    await state.driver.setEffect({
      effect: +$('#effect').value, speed: +$('#speed').value, brightness: +$('#brightness').value, color: currentColor(),
    });
    toast('Effect applied.');
  }, 'Applying effect failed'));
  $('#save-device').addEventListener('click', () => guarded(async () => {
    await state.driver.save();
    toast('Saved to keyboard memory.');
  }, 'Saving failed'));

  // definition
  $('#def-file').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try { await applyDefinition(await readJsonFile(f)); } catch (err) { toast(`Bad definition file: ${err.message}`, true); }
  });
  $('#grid-apply').addEventListener('click', () => guarded(async () => {
    state.driver.applyMatrixGrid(+$('#grid-rows').value, +$('#grid-cols').value);
    await afterLayoutReady();
  }, 'Grid layout failed'));

  // profile
  $('#profile-export').addEventListener('click', exportProfile);
  $('#profile-import').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try { await importProfile(await readJsonFile(f)); } catch (err) { toast(`Import failed: ${err.message}`, true); }
  });
  $('#opt-reapply').checked = store.get('kc.reapply', true);
  $('#opt-reapply').addEventListener('change', (e) => store.set('kc.reapply', e.target.checked));

  // lab
  $('#lab-send').addEventListener('click', labSend);
  $('#scan-run').addEventListener('click', runScan);
  $('#lab-getfeature').addEventListener('click', labReadFeature);
  $('#log-clear').addEventListener('click', () => $('#log').replaceChildren());
  $('#log-copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('#log').textContent); toast('Log copied.'); } catch { toast('Clipboard unavailable.', true); }
  });
  $('#spec-use').addEventListener('click', useSpecText);
  $('#spec-file').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) $('#spec-text').value = await f.text();
  });
  $('#spec-template').addEventListener('click', async () => {
    try { $('#spec-text').value = await (await fetch('specs/TEMPLATE.json')).text(); } catch { toast('Template unavailable offline.', true); }
  });

  setupBoardPointer();
  let resizeTimer;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (state.driver?.layout && !$('#workspace').hidden) renderBoard(); }, 120);
  });

  if (webHidSupported()) {
    navigator.hid.addEventListener('disconnect', (e) => {
      if (state.devices.includes(e.device)) {
        toast('Keyboard disconnected.', true);
        disconnect();
      }
    });
  }
}

async function init() {
  wire();
  if (!webHidSupported()) {
    const b = $('#banner');
    b.hidden = false;
    b.textContent = 'This browser does not support WebHID, so it cannot talk to keyboards. Use Chrome, Edge or Opera on a desktop computer. The demo keyboard still works.';
    $('#btn-connect').disabled = true;
    $$('[data-action=connect]').forEach((x) => { x.disabled = true; });
  } else if (!window.isSecureContext) {
    const b = $('#banner');
    b.hidden = false;
    b.classList.add('err');
    b.textContent = 'WebHID only works on https:// or http://localhost pages.';
  }
  await loadSpecs();
  renderRecent();
}

init();
