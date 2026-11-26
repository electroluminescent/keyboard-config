// Minimal keyboard-layout-editor (KLE) parser, following kle-serial's
// positioning rules. Supports x/y/w/h, rotation (r/rx/ry) and decals.
// Also understands VIA conventions: "row,col" matrix legend and
// "group,option" layout-option legend.

export function parseKle(rows) {
  const keys = [];
  const cur = { x: 0, y: 0, w: 1, h: 1, r: 0, rx: 0, ry: 0, d: false };
  const cluster = { x: 0, y: 0 };
  let rowIndex = 0;

  for (const row of rows) {
    if (!Array.isArray(row)) continue; // metadata object
    for (let i = 0; i < row.length; i++) {
      const item = row[i];
      if (typeof item === 'string') {
        if (!cur.d) {
          keys.push({
            x: cur.x, y: cur.y, w: cur.w, h: cur.h,
            r: cur.r, rx: cur.rx, ry: cur.ry,
            labels: item.split('\n'),
          });
        }
        cur.x += cur.w;
        cur.w = 1; cur.h = 1; cur.d = false;
      } else if (item && typeof item === 'object') {
        if (item.r != null) cur.r = item.r;
        if (item.rx != null) { cur.rx = cluster.x = item.rx; cur.x = cluster.x; cur.y = cluster.y; }
        if (item.ry != null) { cur.ry = cluster.y = item.ry; cur.x = cluster.x; cur.y = cluster.y; }
        if (item.x) cur.x += item.x;
        if (item.y) cur.y += item.y;
        if (item.w) cur.w = item.w;
        if (item.h) cur.h = item.h;
        if (item.d) cur.d = true;
      }
    }
    cur.y += 1;
    cur.x = cur.rx;
    rowIndex++;
  }
  return keys;
}

const PAIR = /^\s*(\d+)\s*,\s*(\d+)\s*$/;

/**
 * Convert a VIA/Vial keyboard definition (layouts.keymap in KLE format)
 * into the app's layout model. Keys belonging to non-default layout options
 * are dropped (option 0 of each group is kept).
 */
export function layoutFromViaDefinition(def, chosenOptions = {}) {
  const raw = parseKle(def.layouts?.keymap || []);
  const keys = [];
  for (const k of raw) {
    const pairs = k.labels.map((l) => PAIR.exec(l || '')).map((m, idx) => (m ? { idx, a: +m[1], b: +m[2] } : null)).filter(Boolean);
    if (!pairs.length) continue;
    const matrix = pairs[0];
    const option = pairs.find((p) => p.idx > matrix.idx);
    if (option) {
      const wanted = chosenOptions[option.a] ?? 0;
      if (option.b !== wanted) continue;
      k.optionGroup = option.a;
    }
    keys.push({
      id: `${matrix.a},${matrix.b}`,
      matrix: [matrix.a, matrix.b],
      x: k.x, y: k.y, w: k.w, h: k.h, r: k.r, rx: k.rx, ry: k.ry,
      optionGroup: k.optionGroup,
    });
  }
  // Layout options move whole groups; normalise so the board starts at 0,0.
  return normalise({ name: def.name || 'Keyboard', keys });
}

export function normalise(layout) {
  if (!layout.keys.length) return { ...layout, width: 1, height: 1 };
  const minX = Math.min(...layout.keys.map((k) => k.x));
  const minY = Math.min(...layout.keys.map((k) => k.y));
  for (const k of layout.keys) {
    k.x -= minX; k.y -= minY;
    if (k.r) { k.rx -= minX; k.ry -= minY; }
  }
  const width = Math.max(...layout.keys.map((k) => k.x + k.w));
  const height = Math.max(...layout.keys.map((k) => k.y + k.h));
  return { ...layout, width, height };
}
