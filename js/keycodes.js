// Canonical keycode catalogue.
//
// Every assignable action has an `id`. Drivers translate ids to whatever their
// firmware expects:
//   - `hid`      : USB HID Keyboard/Keypad page (0x07) usage
//   - `consumer` : USB HID Consumer page (0x0C) usage
//   - `qmk`      : QMK/VIA 16-bit keycode (basic keycodes equal the HID usage)
//   - `code`     : KeyboardEvent.code name; built-in layouts use these as key ids
//
// Layer actions (MO/TG/TO) are encoded by the driver because the numeric
// ranges differ between QMK keycode versions.

const K = [];
const add = (id, label, group, hid, extra = {}) =>
  K.push({ id, label, group, hid, qmk: hid, ...extra });

// Letters
for (let i = 0; i < 26; i++) {
  const ch = String.fromCharCode(65 + i);
  add(`KC_${ch}`, ch, 'Letters', 0x04 + i, { code: `Key${ch}` });
}
// Digits 1..9, 0
['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'].forEach((d, i) =>
  add(`KC_${d}`, d, 'Numbers', 0x1e + i, { code: `Digit${d}`, shifted: '!@#$%^&*()'[i] }));

const basic = [
  ['KC_ENTER', 'Enter', 'Editing', 0x28, 'Enter'],
  ['KC_ESCAPE', 'Esc', 'Editing', 0x29, 'Escape'],
  ['KC_BACKSPACE', 'Bksp', 'Editing', 0x2a, 'Backspace'],
  ['KC_TAB', 'Tab', 'Editing', 0x2b, 'Tab'],
  ['KC_SPACE', 'Space', 'Editing', 0x2c, 'Space'],
  ['KC_MINUS', '-', 'Symbols', 0x2d, 'Minus', '_'],
  ['KC_EQUAL', '=', 'Symbols', 0x2e, 'Equal', '+'],
  ['KC_LEFT_BRACKET', '[', 'Symbols', 0x2f, 'BracketLeft', '{'],
  ['KC_RIGHT_BRACKET', ']', 'Symbols', 0x30, 'BracketRight', '}'],
  ['KC_BACKSLASH', '\\', 'Symbols', 0x31, 'Backslash', '|'],
  ['KC_NONUS_HASH', '#', 'International', 0x32, 'IntlHash', '~'],
  ['KC_SEMICOLON', ';', 'Symbols', 0x33, 'Semicolon', ':'],
  ['KC_QUOTE', "'", 'Symbols', 0x34, 'Quote', '"'],
  ['KC_GRAVE', '`', 'Symbols', 0x35, 'Backquote', '~'],
  ['KC_COMMA', ',', 'Symbols', 0x36, 'Comma', '<'],
  ['KC_DOT', '.', 'Symbols', 0x37, 'Period', '>'],
  ['KC_SLASH', '/', 'Symbols', 0x38, 'Slash', '?'],
  ['KC_CAPS_LOCK', 'Caps', 'Editing', 0x39, 'CapsLock'],
];
basic.forEach(([id, label, group, hid, code, shifted]) => add(id, label, group, hid, { code, shifted }));

for (let i = 1; i <= 12; i++) add(`KC_F${i}`, `F${i}`, 'Function', 0x39 + i, { code: `F${i}` });

const nav = [
  ['KC_PRINT_SCREEN', 'PrtSc', 0x46, 'PrintScreen'],
  ['KC_SCROLL_LOCK', 'ScrLk', 0x47, 'ScrollLock'],
  ['KC_PAUSE', 'Pause', 0x48, 'Pause'],
  ['KC_INSERT', 'Ins', 0x49, 'Insert'],
  ['KC_HOME', 'Home', 0x4a, 'Home'],
  ['KC_PAGE_UP', 'PgUp', 0x4b, 'PageUp'],
  ['KC_DELETE', 'Del', 0x4c, 'Delete'],
  ['KC_END', 'End', 0x4d, 'End'],
  ['KC_PAGE_DOWN', 'PgDn', 0x4e, 'PageDown'],
  ['KC_RIGHT', '→', 0x4f, 'ArrowRight'],
  ['KC_LEFT', '←', 0x50, 'ArrowLeft'],
  ['KC_DOWN', '↓', 0x51, 'ArrowDown'],
  ['KC_UP', '↑', 0x52, 'ArrowUp'],
];
nav.forEach(([id, label, hid, code]) => add(id, label, 'Navigation', hid, { code }));

const numpad = [
  ['KC_NUM_LOCK', 'Num', 0x53, 'NumLock'],
  ['KC_KP_SLASH', 'N/', 0x54, 'NumpadDivide'],
  ['KC_KP_ASTERISK', 'N*', 0x55, 'NumpadMultiply'],
  ['KC_KP_MINUS', 'N-', 0x56, 'NumpadSubtract'],
  ['KC_KP_PLUS', 'N+', 0x57, 'NumpadAdd'],
  ['KC_KP_ENTER', 'NEnt', 0x58, 'NumpadEnter'],
];
numpad.forEach(([id, label, hid, code]) => add(id, label, 'Numpad', hid, { code }));
for (let i = 1; i <= 9; i++) add(`KC_KP_${i}`, `N${i}`, 'Numpad', 0x58 + i, { code: `Numpad${i}` });
add('KC_KP_0', 'N0', 'Numpad', 0x62, { code: 'Numpad0' });
add('KC_KP_DOT', 'N.', 'Numpad', 0x63, { code: 'NumpadDecimal' });
add('KC_NONUS_BACKSLASH', 'ISO\\', 'International', 0x64, { code: 'IntlBackslash' });
add('KC_APPLICATION', 'Menu', 'Editing', 0x65, { code: 'ContextMenu' });
add('KC_KB_POWER', 'Power', 'System', 0x66, { code: 'Power' });
add('KC_KP_EQUAL', 'N=', 'Numpad', 0x67, { code: 'NumpadEqual' });
for (let i = 13; i <= 24; i++) add(`KC_F${i}`, `F${i}`, 'Function', 0x68 + (i - 13), { code: `F${i}` });

const intl = [
  ['KC_INTERNATIONAL_1', 'Ro', 0x87, 'IntlRo'],
  ['KC_INTERNATIONAL_2', 'Kana', 0x88, 'KanaMode'],
  ['KC_INTERNATIONAL_3', '¥', 0x89, 'IntlYen'],
  ['KC_INTERNATIONAL_4', 'Henk', 0x8a, 'Convert'],
  ['KC_INTERNATIONAL_5', 'MHen', 0x8b, 'NonConvert'],
  ['KC_LANGUAGE_1', 'Lang1', 0x90, 'Lang1'],
  ['KC_LANGUAGE_2', 'Lang2', 0x91, 'Lang2'],
];
intl.forEach(([id, label, hid, code]) => add(id, label, 'International', hid, { code }));

const mods = [
  ['KC_LEFT_CTRL', 'LCtrl', 0xe0, 'ControlLeft'],
  ['KC_LEFT_SHIFT', 'LShift', 0xe1, 'ShiftLeft'],
  ['KC_LEFT_ALT', 'LAlt', 0xe2, 'AltLeft'],
  ['KC_LEFT_GUI', 'LWin', 0xe3, 'MetaLeft'],
  ['KC_RIGHT_CTRL', 'RCtrl', 0xe4, 'ControlRight'],
  ['KC_RIGHT_SHIFT', 'RShift', 0xe5, 'ShiftRight'],
  ['KC_RIGHT_ALT', 'RAlt', 0xe6, 'AltRight'],
  ['KC_RIGHT_GUI', 'RWin', 0xe7, 'MetaRight'],
];
mods.forEach(([id, label, hid, code]) => add(id, label, 'Modifiers', hid, { code }));

// Media / consumer keys. QMK keeps these in the basic range (0xA8..).
const media = [
  ['KC_AUDIO_MUTE', 'Mute', 0xa8, 0xe2],
  ['KC_AUDIO_VOL_UP', 'Vol+', 0xa9, 0xe9],
  ['KC_AUDIO_VOL_DOWN', 'Vol-', 0xaa, 0xea],
  ['KC_MEDIA_NEXT_TRACK', 'Next', 0xab, 0xb5],
  ['KC_MEDIA_PREV_TRACK', 'Prev', 0xac, 0xb6],
  ['KC_MEDIA_STOP', 'Stop', 0xad, 0xb7],
  ['KC_MEDIA_PLAY_PAUSE', 'Play', 0xae, 0xcd],
];
media.forEach(([id, label, qmk, consumer]) =>
  K.push({ id, label, group: 'Media', hid: null, qmk, consumer }));

// Special
K.push({ id: 'KC_NO', label: '', group: 'Special', hid: 0x00, qmk: 0x0000, title: 'No action' });
K.push({ id: 'KC_TRANSPARENT', label: '▽', group: 'Special', hid: null, qmk: 0x0001, title: 'Transparent (fall through to lower layer)' });

// Layer actions (encoded by the driver)
for (const fn of ['MO', 'TG', 'TO']) {
  for (let n = 0; n < 4; n++) {
    K.push({ id: `${fn}(${n})`, label: `${fn}(${n})`, group: 'Layers', hid: null, qmk: null, layer: { fn, n } });
  }
}

export const KEYCODES = K;
export const BY_ID = new Map(K.map((k) => [k.id, k]));
export const BY_CODE = new Map(K.filter((k) => k.code).map((k) => [k.code, k]));
const BY_QMK = new Map(K.filter((k) => k.qmk != null).map((k) => [k.qmk, k]));
const BY_HID = new Map(K.filter((k) => k.hid != null).map((k) => [k.hid, k]));
export const GROUPS = [...new Set(K.map((k) => k.group))];

/** Return the keycode entry that a physical key (KeyboardEvent.code) produces by default. */
export function defaultForCode(code) {
  return BY_CODE.get(code) || null;
}

export function byId(id) {
  if (BY_ID.has(id)) return BY_ID.get(id);
  const raw = /^RAW_([0-9A-F]{4})$/i.exec(id);
  if (raw) return rawEntry(parseInt(raw[1], 16));
  return null;
}

/** Synthetic entry for a code we don't know how to name. */
export function rawEntry(value) {
  const hex = value.toString(16).toUpperCase().padStart(4, '0');
  return { id: `RAW_${hex}`, label: `0x${hex}`, group: 'Raw', hid: null, qmk: value, raw: true };
}

// QMK modifier-wrapped keys: 0x0100-0x1FFF => mods (5 bits) << 8 | basic
const MOD_NAMES = [['C', 1], ['S', 2], ['A', 4], ['G', 8]];

/** Decode a QMK keycode. `layerRanges` comes from the driver (version dependent). */
export function fromQmk(value, layerRanges) {
  if (BY_QMK.has(value)) return BY_QMK.get(value);
  if (layerRanges) {
    for (const [fn, base] of Object.entries(layerRanges)) {
      if (value >= base && value < base + 32) {
        const n = value - base;
        return BY_ID.get(`${fn}(${n})`) || { id: `${fn}(${n})`, label: `${fn}(${n})`, group: 'Layers', layer: { fn, n } };
      }
    }
  }
  if (value >= 0x0100 && value <= 0x1fff) {
    const base = BY_QMK.get(value & 0xff);
    const m = (value >> 8) & 0x1f;
    if (base) {
      const right = m & 0x10 ? 'R' : '';
      const prefix = MOD_NAMES.filter(([, bit]) => m & bit).map(([n]) => right + n).join('+');
      return { ...rawEntry(value), label: `${prefix}(${base.label})` };
    }
  }
  return rawEntry(value);
}

export function fromHid(usage) {
  return BY_HID.get(usage) || rawEntry(usage);
}
