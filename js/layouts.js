// Built-in physical layouts. Legends are KeyboardEvent.code names, which are
// also used as key ids (see keycodes.js).
import { parseKle, normalise } from './kle.js';

const ANSI_104 = [
  ['Escape', { x: 1 }, 'F1', 'F2', 'F3', 'F4', { x: 0.5 }, 'F5', 'F6', 'F7', 'F8', { x: 0.5 }, 'F9', 'F10', 'F11', 'F12',
    { x: 0.25 }, 'PrintScreen', 'ScrollLock', 'Pause'],
  [{ y: 0.5 }, 'Backquote', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0',
    'Minus', 'Equal', { w: 2 }, 'Backspace', { x: 0.25 }, 'Insert', 'Home', 'PageUp',
    { x: 0.25 }, 'NumLock', 'NumpadDivide', 'NumpadMultiply', 'NumpadSubtract'],
  [{ w: 1.5 }, 'Tab', 'KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI', 'KeyO', 'KeyP', 'BracketLeft', 'BracketRight',
    { w: 1.5 }, 'Backslash', { x: 0.25 }, 'Delete', 'End', 'PageDown',
    { x: 0.25 }, 'Numpad7', 'Numpad8', 'Numpad9', { h: 2 }, 'NumpadAdd'],
  [{ w: 1.75 }, 'CapsLock', 'KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL', 'Semicolon', 'Quote',
    { w: 2.25 }, 'Enter', { x: 3.5 }, 'Numpad4', 'Numpad5', 'Numpad6'],
  [{ w: 2.25 }, 'ShiftLeft', 'KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'KeyM', 'Comma', 'Period', 'Slash',
    { w: 2.75 }, 'ShiftRight', { x: 1.25 }, 'ArrowUp', { x: 1.25 }, 'Numpad1', 'Numpad2', 'Numpad3', { h: 2 }, 'NumpadEnter'],
  [{ w: 1.25 }, 'ControlLeft', { w: 1.25 }, 'MetaLeft', { w: 1.25 }, 'AltLeft', { w: 6.25 }, 'Space',
    { w: 1.25 }, 'AltRight', { w: 1.25 }, 'MetaRight', { w: 1.25 }, 'ContextMenu', { w: 1.25 }, 'ControlRight',
    { x: 0.25 }, 'ArrowLeft', 'ArrowDown', 'ArrowRight', { x: 0.25, w: 2 }, 'Numpad0', 'NumpadDecimal'],
];

function fromKleCodes(name, kle, filter = () => true) {
  const keys = parseKle(kle)
    .map((k) => ({ id: k.labels[0], x: k.x, y: k.y, w: k.w, h: k.h, r: k.r, rx: k.rx, ry: k.ry }))
    .filter(filter);
  return normalise({ name, keys });
}

const MAIN_BLOCK_WIDTH = 15;
const NUMPAD_X = 18.5;

export const BUILTIN_LAYOUTS = {
  'ansi-104': () => fromKleCodes('ANSI full-size (104)', ANSI_104),
  'ansi-87': () => fromKleCodes('ANSI TKL (87)', ANSI_104, (k) => k.x < NUMPAD_X),
  'ansi-61': () => fromKleCodes('ANSI 60% (61)', ANSI_104, (k) => k.y >= 1 && k.x < MAIN_BLOCK_WIDTH),
};

export function builtinLayout(id) {
  const make = BUILTIN_LAYOUTS[id];
  if (!make) throw new Error(`Unknown built-in layout "${id}"`);
  return { id, ...make() };
}
