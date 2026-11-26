// Colour helpers. RGB/HSV components are 0-255 (QMK convention for HSV).

export function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new Error(`Bad colour "${hex}"`);
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

export function rgbToHex({ r, g, b }) {
  return '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
}

export function rgbToHsv({ r, g, b }) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
    if (h < 0) h += 1;
  }
  return {
    h: Math.round(h * 255) & 255,
    s: max === 0 ? 0 : Math.round((d / max) * 255),
    v: max,
  };
}

export function hsvToRgb({ h, s, v }) {
  const H = (h / 255) * 6;
  const S = s / 255;
  const V = v / 255;
  const i = Math.floor(H) % 6;
  const f = H - Math.floor(H);
  const p = V * (1 - S);
  const q = V * (1 - f * S);
  const t = V * (1 - (1 - f) * S);
  const [r, g, b] = [[V, t, p], [q, V, p], [p, V, t], [p, q, V], [t, p, V], [V, p, q]][i];
  return { r: Math.round(r * 255), g: Math.round(g * 255), b: Math.round(b * 255) };
}

export function scale({ r, g, b }, k) {
  return { r: Math.round(r * k), g: Math.round(g * k), b: Math.round(b * k) };
}

export function mix(a, b, t) {
  return { r: Math.round(a.r + (b.r - a.r) * t), g: Math.round(a.g + (b.g - a.g) * t), b: Math.round(a.b + (b.b - a.b) * t) };
}

/** Readable text colour for a given background. */
export function contrastText({ r, g, b }) {
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#111' : '#f5f5f5';
}
