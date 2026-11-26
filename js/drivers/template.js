// Packet template engine for declarative device specs.
//
// A template is a whitespace-separated list of tokens:
//   AA            literal hex byte
//   {name}        variable, one byte (value & 0xFF)
//   {name:le16}   variable as 16-bit little endian (also be16, le32, be32)
//   {data}        insert a byte array variable (e.g. a lighting frame chunk)
//   {sum8}        8-bit sum of all bytes before this token
//   {sum8:N}      8-bit sum of bytes from index N up to this token
//   {xor8} / {xor8:N}   XOR of the same ranges
//   {neg8} / {neg8:N}   two's complement of the 8-bit sum (0x100 - sum) & 0xFF
// Anything more exotic (CRCs, encryption) belongs in a JavaScript driver.
// Output is zero-padded (or truncated) to `length`.

const WIDTHS = { le16: [2, true], be16: [2, false], le32: [4, true], be32: [4, false] };

export function render(template, vars = {}, length = null) {
  const out = [];
  const tokens = String(template).trim().split(/\s+/).filter(Boolean);
  for (const tok of tokens) {
    const m = /^\{([a-zA-Z_][\w]*)(?::([\w]+))?\}$/.exec(tok);
    if (!m) {
      if (!/^(0x)?[0-9a-fA-F]{1,2}$/.test(tok)) throw new Error(`Bad template token "${tok}"`);
      out.push(parseInt(tok.replace(/^0x/, ''), 16));
      continue;
    }
    const [, name, mod] = m;
    if (name === 'sum8' || name === 'xor8' || name === 'neg8') {
      const from = mod ? parseInt(mod, 10) : 0;
      const slice = out.slice(from);
      let v = name === 'xor8' ? slice.reduce((a, b) => a ^ b, 0) : slice.reduce((a, b) => a + b, 0);
      if (name === 'neg8') v = 0x100 - (v & 0xff);
      out.push(v & 0xff);
      continue;
    }
    if (!(name in vars)) throw new Error(`Template variable "${name}" is not available here`);
    const val = vars[name];
    if (val instanceof Uint8Array || Array.isArray(val)) {
      out.push(...val);
      continue;
    }
    if (mod) {
      const spec = WIDTHS[mod];
      if (!spec) throw new Error(`Unknown width "${mod}" in "${tok}"`);
      const [n, little] = spec;
      const bytes = [];
      for (let i = 0; i < n; i++) bytes.push(Math.floor(val / 256 ** i) & 0xff);
      out.push(...(little ? bytes : bytes.reverse()));
    } else {
      out.push(val & 0xff);
    }
  }
  if (length == null) return Uint8Array.from(out);
  const buf = new Uint8Array(length);
  buf.set(out.slice(0, length));
  return buf;
}
