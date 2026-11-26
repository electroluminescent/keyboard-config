// Small LZMA / LZMA2 / XZ decoder (decompression only, no integrity checks).
// Used to read the compressed keyboard definition that Vial firmware embeds.
// Based on the reference decoder in the LZMA SDK (LzmaSpec.cpp).

const kNumStates = 12;
const kNumPosBitsMax = 4;
const kNumLenToPosStates = 4;
const kEndPosModelIndex = 14;
const kNumFullDistances = 128;
const kMatchMinLen = 2;

class RangeDecoder {
  constructor(buf, pos) {
    this.buf = buf;
    this.pos = pos;
    if (buf[this.pos++] !== 0) throw new Error('LZMA: corrupt range coder header');
    this.range = 0xffffffff;
    this.code = 0;
    for (let i = 0; i < 4; i++) this.code = this.code * 256 + buf[this.pos++];
    if (this.code === this.range) throw new Error('LZMA: corrupt data');
  }
  normalize() {
    if (this.range < 0x1000000) {
      this.range *= 256;
      this.code = this.code * 256 + (this.buf[this.pos++] ?? 0);
    }
  }
  directBits(n) {
    let res = 0;
    while (n--) {
      this.range = Math.floor(this.range / 2);
      let bit = 0;
      if (this.code >= this.range) { this.code -= this.range; bit = 1; }
      this.normalize();
      res = res * 2 + bit;
    }
    return res;
  }
  bit(probs, i) {
    const p = probs[i];
    const bound = Math.floor(this.range / 2048) * p;
    let b;
    if (this.code < bound) {
      probs[i] = p + ((2048 - p) >> 5);
      this.range = bound;
      b = 0;
    } else {
      probs[i] = p - (p >> 5);
      this.code -= bound;
      this.range -= bound;
      b = 1;
    }
    this.normalize();
    return b;
  }
  tree(probs, base, numBits) {
    let m = 1;
    for (let i = 0; i < numBits; i++) m = (m << 1) + this.bit(probs, base + m);
    return m - (1 << numBits);
  }
  reverseTree(probs, base, numBits) {
    let m = 1;
    let sym = 0;
    for (let i = 0; i < numBits; i++) {
      const b = this.bit(probs, base + m);
      m = (m << 1) + b;
      sym |= b << i;
    }
    return sym;
  }
}

const newProbs = (n) => new Uint16Array(n).fill(1024);

class LenDecoder {
  constructor() {
    this.choice = newProbs(2);
    this.low = newProbs(16 << 3);
    this.mid = newProbs(16 << 3);
    this.high = newProbs(256);
  }
  decode(rc, posState) {
    if (rc.bit(this.choice, 0) === 0) return rc.tree(this.low, posState << 3, 3);
    if (rc.bit(this.choice, 1) === 0) return 8 + rc.tree(this.mid, posState << 3, 3);
    return 16 + rc.tree(this.high, 0, 8);
  }
}

class Output {
  constructor(sizeHint = 1 << 16) {
    this.buf = new Uint8Array(Math.max(sizeHint, 256));
    this.len = 0;
    this.dictStart = 0;
  }
  ensure(extra) {
    if (this.len + extra <= this.buf.length) return;
    let n = this.buf.length * 2;
    while (n < this.len + extra) n *= 2;
    const nb = new Uint8Array(n);
    nb.set(this.buf.subarray(0, this.len));
    this.buf = nb;
  }
  put(b) { this.ensure(1); this.buf[this.len++] = b; }
  get(dist) { return this.buf[this.len - dist]; } // dist >= 1
  get pos() { return this.len - this.dictStart; }
  copyMatch(dist, len) {
    this.ensure(len);
    for (let i = 0; i < len; i++) { this.buf[this.len] = this.buf[this.len - dist]; this.len++; }
  }
  result() { return this.buf.slice(0, this.len); }
}

export class LzmaDecoder {
  constructor(out) {
    this.out = out;
    this.dictSize = 0;
  }
  setProps(byte) {
    if (byte >= 9 * 5 * 5) throw new Error('LZMA: bad properties');
    this.lc = byte % 9; byte = Math.floor(byte / 9);
    this.lp = byte % 5; this.pb = Math.floor(byte / 5);
  }
  resetState() {
    this.lit = newProbs(0x300 << (this.lc + this.lp));
    this.posSlot = newProbs(kNumLenToPosStates << 6);
    this.posDecoders = newProbs(1 + kNumFullDistances - kEndPosModelIndex);
    this.align = newProbs(16);
    this.isMatch = newProbs(kNumStates << kNumPosBitsMax);
    this.isRep = newProbs(kNumStates);
    this.isRepG0 = newProbs(kNumStates);
    this.isRepG1 = newProbs(kNumStates);
    this.isRepG2 = newProbs(kNumStates);
    this.isRep0Long = newProbs(kNumStates << kNumPosBitsMax);
    this.lenDec = new LenDecoder();
    this.repLenDec = new LenDecoder();
    this.state = 0;
    this.rep0 = this.rep1 = this.rep2 = this.rep3 = 0;
  }

  decodeLiteral(rc) {
    const out = this.out;
    const prev = out.pos > 0 ? out.get(1) : 0;
    const litState = ((out.pos & ((1 << this.lp) - 1)) << this.lc) + (prev >> (8 - this.lc));
    const base = 0x300 * litState;
    const probs = this.lit;
    let sym = 1;
    if (this.state >= 7) {
      let matchByte = out.get(this.rep0 + 1);
      do {
        const matchBit = (matchByte >> 7) & 1;
        matchByte <<= 1;
        const b = rc.bit(probs, base + ((1 + matchBit) << 8) + sym);
        sym = (sym << 1) | b;
        if (matchBit !== b) break;
      } while (sym < 0x100);
    }
    while (sym < 0x100) sym = (sym << 1) | rc.bit(probs, base + sym);
    out.put(sym - 0x100);
  }

  decodeDistance(rc, len) {
    const lenState = Math.min(len, kNumLenToPosStates - 1);
    const posSlot = rc.tree(this.posSlot, lenState << 6, 6);
    if (posSlot < 4) return posSlot;
    const numDirectBits = (posSlot >> 1) - 1;
    let dist = (2 | (posSlot & 1)) * 2 ** numDirectBits;
    if (posSlot < kEndPosModelIndex) {
      dist += rc.reverseTree(this.posDecoders, dist - posSlot, numDirectBits);
    } else {
      dist += rc.directBits(numDirectBits - 4) * 16;
      dist += rc.reverseTree(this.align, 0, 4);
    }
    return dist;
  }

  /**
   * Decode from `rc`. If `unpackSize` is a number, stop after that many bytes
   * (LZMA2 chunks / sized .lzma). If null, run until the end marker.
   */
  run(rc, unpackSize) {
    const out = this.out;
    const sized = unpackSize != null;
    let remaining = sized ? unpackSize : Infinity;
    const pbMask = (1 << this.pb) - 1;
    while (remaining > 0) {
      const posState = out.pos & pbMask;
      const st = this.state;
      if (rc.bit(this.isMatch, (st << kNumPosBitsMax) + posState) === 0) {
        this.decodeLiteral(rc);
        this.state = st < 4 ? 0 : st < 10 ? st - 3 : st - 6;
        remaining--;
        continue;
      }
      let len;
      if (rc.bit(this.isRep, st) !== 0) {
        if (out.pos === 0) throw new Error('LZMA: corrupt data');
        if (rc.bit(this.isRepG0, st) === 0) {
          if (rc.bit(this.isRep0Long, (st << kNumPosBitsMax) + posState) === 0) {
            this.state = st < 7 ? 9 : 11;
            out.put(out.get(this.rep0 + 1));
            remaining--;
            continue;
          }
        } else {
          let dist;
          if (rc.bit(this.isRepG1, st) === 0) {
            dist = this.rep1;
          } else {
            if (rc.bit(this.isRepG2, st) === 0) dist = this.rep2;
            else { dist = this.rep3; this.rep3 = this.rep2; }
            this.rep2 = this.rep1;
          }
          this.rep1 = this.rep0;
          this.rep0 = dist;
        }
        len = this.repLenDec.decode(rc, posState);
        this.state = st < 7 ? 8 : 11;
      } else {
        this.rep3 = this.rep2; this.rep2 = this.rep1; this.rep1 = this.rep0;
        len = this.lenDec.decode(rc, posState);
        this.state = st < 7 ? 7 : 10;
        this.rep0 = this.decodeDistance(rc, len);
        if (this.rep0 === 0xffffffff) return; // end marker
        if (this.rep0 >= out.pos) throw new Error('LZMA: distance beyond dictionary');
      }
      len += kMatchMinLen;
      if (len > remaining) len = remaining;
      out.copyMatch(this.rep0 + 1, len);
      remaining -= len;
    }
  }
}

function readU32LE(b, p) { return b[p] + b[p + 1] * 256 + b[p + 2] * 65536 + b[p + 3] * 16777216; }

/** Decode a legacy .lzma ("LZMA alone") stream. */
export function decodeLzmaAlone(buf) {
  let size = 0;
  let known = false;
  for (let i = 0; i < 8; i++) if (buf[5 + i] !== 0xff) known = true;
  if (known) for (let i = 7; i >= 0; i--) size = size * 256 + buf[5 + i];
  const out = new Output(known ? size : buf.length * 4);
  const dec = new LzmaDecoder(out);
  dec.setProps(buf[0]);
  dec.dictSize = readU32LE(buf, 1);
  dec.resetState();
  const rc = new RangeDecoder(buf, 13);
  dec.run(rc, known ? size : null);
  return out.result();
}

/** Decode LZMA2 chunks starting at `pos`. Returns the position after the end byte. */
function decodeLzma2(buf, pos, out) {
  const dec = new LzmaDecoder(out);
  let needProps = true;
  for (;;) {
    const control = buf[pos++];
    if (control === undefined) throw new Error('LZMA2: truncated');
    if (control === 0x00) return pos;
    if (control === 0x01 || control === 0x02) {
      if (control === 0x01) out.dictStart = out.len;
      const size = ((buf[pos] << 8) | buf[pos + 1]) + 1;
      pos += 2;
      out.ensure(size);
      for (let i = 0; i < size; i++) out.put(buf[pos + i]);
      pos += size;
      continue;
    }
    if (control < 0x80) throw new Error('LZMA2: bad control byte');
    const unpacked = ((control & 0x1f) << 16) + (buf[pos] << 8) + buf[pos + 1] + 1;
    const packed = (buf[pos + 2] << 8) + buf[pos + 3] + 1;
    pos += 4;
    const mode = (control >> 5) & 3;
    if (mode === 3) out.dictStart = out.len;
    if (mode >= 2) { dec.setProps(buf[pos++]); needProps = false; }
    if (needProps) throw new Error('LZMA2: missing properties');
    if (mode >= 1) dec.resetState();
    const rc = new RangeDecoder(buf, pos);
    dec.run(rc, unpacked);
    pos += packed;
  }
}

function readVarint(buf, pos) {
  let v = 0;
  let shift = 0;
  for (;;) {
    const b = buf[pos++];
    v += (b & 0x7f) * 2 ** shift;
    if (!(b & 0x80)) return [v, pos];
    shift += 7;
  }
}

const CHECK_SIZES = { 0: 0, 1: 4, 4: 8, 10: 32 };

/** Decode an .xz stream whose blocks use a single LZMA2 filter. */
export function decodeXz(buf) {
  const magic = [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00];
  if (!magic.every((b, i) => buf[i] === b)) throw new Error('XZ: bad magic');
  const checkType = buf[7] & 0x0f;
  const checkSize = CHECK_SIZES[checkType] ?? 4 * 2 ** Math.floor((checkType - 1) / 3);
  let pos = 12;
  const out = new Output(buf.length * 4);
  for (;;) {
    const sizeByte = buf[pos];
    if (sizeByte === 0x00) break; // index
    const headerSize = (sizeByte + 1) * 4;
    const blockStart = pos;
    const flags = buf[pos + 1];
    let p = pos + 2;
    if (flags & 0x40) [, p] = readVarint(buf, p);
    if (flags & 0x80) [, p] = readVarint(buf, p);
    const numFilters = (flags & 3) + 1;
    for (let f = 0; f < numFilters; f++) {
      let id;
      [id, p] = readVarint(buf, p);
      let propSize;
      [propSize, p] = readVarint(buf, p);
      if (id !== 0x21 || numFilters !== 1) throw new Error('XZ: only plain LZMA2 blocks are supported');
      p += propSize;
    }
    pos = blockStart + headerSize;
    out.dictStart = out.len;
    pos = decodeLzma2(buf, pos, out);
    while ((pos - blockStart) % 4) pos++; // block padding
    pos += checkSize;
  }
  return out.result();
}

/** Auto-detect XZ or LZMA-alone. */
export function decompress(buf) {
  if (buf[0] === 0xfd && buf[1] === 0x37) return decodeXz(buf);
  return decodeLzmaAlone(buf);
}
