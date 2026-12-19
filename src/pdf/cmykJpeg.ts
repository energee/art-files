// pdf/cmykJpeg.ts — a baseline JPEG encoder for CMYK rasters, so a CMYK PDF
// keeps JPEG art compressed (DCTDecode) instead of re-embedding it as Flate
// samples several times larger. jpeg-js encodes only 3-component YCbCr.
//
// The output follows Photoshop's CMYK JPEGs, which every PDF reader handles:
// an Adobe APP14 marker with transform 2 (YCCK) and inverted samples, so the
// PDF image needs /Decode [1 0 1 0 1 0 1 0] (CMYK_JPEG_DECODE). C, M and Y
// travel as YCbCr, with chroma subsampled 2x2 when the source JPEG's was, and
// K as a full-resolution fourth component. Algorithms and tables are the standard
// ones from ITU-T T.81: the Arai-Agui-Nakajima forward DCT (as in IJG's
// jfdctflt.c, which jpeg-js's encoder also follows), Annex K.1
// quantisation tables scaled by the IJG quality formula, and the Annex K.3
// Huffman tables.

/** Map the stored, inverted samples back to ink coverage (0 = no ink). */
export const CMYK_JPEG_DECODE = [1, 0, 1, 0, 1, 0, 1, 0];

const ZIGZAG = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21,
  28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61,
  54, 47, 55, 62, 63,
];
const LUMA_Q = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29,
  51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120,
  101, 72, 92, 95, 98, 112, 100, 103, 99,
];
const CHROMA_Q = [
  17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99,
  99, 99, 99, 99, ...new Array<number>(32).fill(99),
];
// Annex K.3: code counts per length 1-16, then the symbols.
const DC_LUMA = { counts: [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0], symbols: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] };
const DC_CHROMA = { counts: [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0], symbols: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] };
const AC_LUMA = {
  counts: [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d],
  symbols: [
    0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07, 0x22, 0x71,
    0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72,
    0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x34, 0x35, 0x36, 0x37,
    0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59,
    0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83,
    0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3,
    0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3,
    0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
    0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa,
  ],
};
const AC_CHROMA = {
  counts: [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77],
  symbols: [
    0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71, 0x13, 0x22,
    0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0, 0x15, 0x62, 0x72, 0xd1,
    0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x35, 0x36,
    0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58,
    0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a,
    0x82, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a,
    0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba,
    0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda,
    0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa,
  ],
};
type HuffmanSpec = typeof DC_LUMA;
/** Code and bit length by symbol (Annex C). */
type Codes = { code: Uint16Array; size: Uint8Array };

function huffmanCodes({ counts, symbols }: HuffmanSpec): Codes {
  const code = new Uint16Array(256);
  const size = new Uint8Array(256);
  let next = 0;
  let k = 0;
  for (let length = 1; length <= 16; length++) {
    for (let i = 0; i < counts[length - 1]; i++) {
      code[symbols[k]] = next++;
      size[symbols[k++]] = length;
    }
    next <<= 1;
  }
  return { code, size };
}

/** Quantisation table in zigzag order, scaled by the IJG quality formula. */
function scaledTable(base: number[], quality: number): Uint8Array {
  const scale = quality < 50 ? 5000 / quality : 200 - quality * 2;
  const table = new Uint8Array(64);
  for (let i = 0; i < 64; i++) table[i] = Math.min(255, Math.max(1, Math.floor((base[ZIGZAG[i]] * scale + 50) / 100)));
  return table;
}

const AAN = [1, 1.387039845, 1.306562965, 1.175875602, 1, 0.785694958, 0.5411961, 0.275899379];
/** Natural-order multipliers that fold the AAN output scaling into quantisation. */
function divisors(zigzagTable: Uint8Array): Float64Array {
  const out = new Float64Array(64);
  for (let i = 0; i < 64; i++) {
    const natural = ZIGZAG[i];
    out[natural] = 1 / (zigzagTable[i] * AAN[natural >> 3] * AAN[natural & 7] * 8);
  }
  return out;
}

/** The IJG quality (clamped to 50-95) whose scaled Annex K luminance table
 *  sums to the same as `luma`, a source JPEG's table 0 in any order, so
 *  re-encoding spends about as many bits as the source did. 90 without one. */
export function qualityOf(luma: readonly number[] | undefined): number {
  if (!luma || luma.length !== 64) return 90;
  const scale = (100 * luma.reduce((a, b) => a + b, 0)) / LUMA_Q.reduce((a, b) => a + b, 0);
  const quality = scale <= 100 ? (200 - scale) / 2 : 5000 / scale;
  return Math.round(Math.min(95, Math.max(50, quality)));
}

/** In-place 1-D AAN forward DCT over 8 samples at `at`, `step` apart. */
function fdct8(d: Float64Array, at: number, step: number): void {
  const p0 = at, p1 = at + step, p2 = at + 2 * step, p3 = at + 3 * step;
  const p4 = at + 4 * step, p5 = at + 5 * step, p6 = at + 6 * step, p7 = at + 7 * step;
  const t0 = d[p0] + d[p7], t7 = d[p0] - d[p7];
  const t1 = d[p1] + d[p6], t6 = d[p1] - d[p6];
  const t2 = d[p2] + d[p5], t5 = d[p2] - d[p5];
  const t3 = d[p3] + d[p4], t4 = d[p3] - d[p4];
  const t10 = t0 + t3, t13 = t0 - t3, t11 = t1 + t2, t12 = t1 - t2;
  d[p0] = t10 + t11;
  d[p4] = t10 - t11;
  const z1 = (t12 + t13) * 0.707106781;
  d[p2] = t13 + z1;
  d[p6] = t13 - z1;
  const s10 = t4 + t5, s11 = t5 + t6, s12 = t6 + t7;
  const z5 = (s10 - s12) * 0.382683433;
  const z2 = 0.5411961 * s10 + z5;
  const z4 = 1.306562965 * s12 + z5;
  const z3 = s11 * 0.707106781;
  const z11 = t7 + z3, z13 = t7 - z3;
  d[p5] = z13 + z2;
  d[p3] = z13 - z2;
  d[p1] = z11 + z4;
  d[p7] = z11 - z4;
}

/** A growing byte buffer with JPEG bit packing and 0xFF stuffing. */
class Writer {
  bytes = new Uint8Array(1 << 16);
  length = 0;
  private bits = 0;
  private count = 0;

  byte(value: number): void {
    if (this.length === this.bytes.length) {
      const grown = new Uint8Array(this.bytes.length * 2);
      grown.set(this.bytes);
      this.bytes = grown;
    }
    this.bytes[this.length++] = value;
  }
  word(value: number): void {
    this.byte(value >> 8);
    this.byte(value & 255);
  }
  write(code: number, size: number): void {
    this.bits = (this.bits << size) | code;
    this.count += size;
    while (this.count >= 8) {
      const value = (this.bits >> (this.count - 8)) & 255;
      this.byte(value);
      if (value === 0xff) this.byte(0);
      this.count -= 8;
    }
    this.bits &= (1 << this.count) - 1;
  }
  /** Pad the last byte with 1 bits, as T.81 requires. */
  flush(): void {
    if (this.count) this.write((1 << (8 - this.count)) - 1, 8 - this.count);
  }
}

/** Encode packed CMYK ink coverage (0 = no ink, 255 = full) at `quality`
 *  (1-100) as a 4-component baseline JPEG, with 2x2 chroma subsampling when
 *  `subsample`; see the file header for the sample polarity and the matching
 *  PDF Decode array. */
export function encodeCmykJpeg(
  inks: Uint8Array, width: number, height: number, quality: number, subsample: boolean,
): Uint8Array {
  const f = subsample ? 2 : 1; // full-resolution samples per chroma sample, each way
  const full = subsample ? 0x22 : 0x11;
  const lumaQ = scaledTable(LUMA_Q, quality);
  const chromaQ = scaledTable(CHROMA_Q, quality);
  const lumaDiv = divisors(lumaQ);
  const chromaDiv = divisors(chromaQ);
  const dc = [huffmanCodes(DC_LUMA), huffmanCodes(DC_CHROMA)];
  const ac = [huffmanCodes(AC_LUMA), huffmanCodes(AC_CHROMA)];
  const out = new Writer();
  const segment = (marker: number, body: number[]) => {
    out.word(marker);
    out.word(body.length + 2);
    for (const b of body) out.byte(b);
  };

  out.word(0xffd8);
  // Adobe APP14: version 100, no flags, transform 2 (YCCK).
  segment(0xffee, [0x41, 0x64, 0x6f, 0x62, 0x65, 0, 100, 0, 0, 0, 0, 2]);
  segment(0xffdb, [0, ...lumaQ, 1, ...chromaQ]);
  // Components: Y and K at full size, Cb and Cr at 1/f.
  segment(0xffc0, [8, height >> 8, height & 255, width >> 8, width & 255, 4,
    1, full, 0, 2, 0x11, 1, 3, 0x11, 1, 4, full, 0]);
  for (const [klass, id, spec] of [[0, 0, DC_LUMA], [1, 0, AC_LUMA], [0, 1, DC_CHROMA], [1, 1, AC_CHROMA]] as const)
    segment(0xffc4, [(klass << 4) | id, ...spec.counts, ...spec.symbols]);
  segment(0xffda, [4, 1, 0x00, 2, 0x11, 3, 0x11, 4, 0x00, 0, 63, 0]);

  const block = new Float64Array(64);
  const q = new Int16Array(64);
  const previous = [0, 0, 0, 0];
  const encodeBlock = (component: number, table: number) => {
    for (let i = 0; i < 8; i++) fdct8(block, i * 8, 1);
    for (let i = 0; i < 8; i++) fdct8(block, i, 8);
    const div = table ? chromaDiv : lumaDiv;
    for (let i = 0; i < 64; i++) q[i] = Math.round(block[ZIGZAG[i]] * div[ZIGZAG[i]]);
    const diff = q[0] - previous[component];
    previous[component] = q[0];
    emit(dc[table], diff, 0);
    let run = 0;
    for (let i = 1; i < 64; i++) {
      if (!q[i]) { run++; continue; }
      while (run > 15) { out.write(ac[table].code[0xf0], ac[table].size[0xf0]); run -= 16; }
      emit(ac[table], q[i], run);
      run = 0;
    }
    if (run) out.write(ac[table].code[0], ac[table].size[0]);
  };
  // A value as its Huffman category symbol (with a zero run for AC), then
  // its magnitude bits, one's-complemented when negative.
  function emit(codes: Codes, value: number, run: number) {
    const magnitude = Math.abs(value);
    const category = magnitude ? 32 - Math.clz32(magnitude) : 0;
    const symbol = (run << 4) | category;
    out.write(codes.code[symbol], codes.size[symbol]);
    if (category) out.write(value < 0 ? value - 1 + (1 << category) : value, category);
  }

  // Stored samples, level-shifted: YCbCr of (C, M, Y) as R, G, B (the
  // decoder's YCCK step yields 255 - R = 255 - C), and 255 - K.
  const sample = (x: number, y: number, channel: number) => {
    const at = (Math.min(y, height - 1) * width + Math.min(x, width - 1)) * 4;
    const c = inks[at], m = inks[at + 1], yy = inks[at + 2];
    switch (channel) {
      case 0: return 0.299 * c + 0.587 * m + 0.114 * yy - 128;
      case 1: return -0.168736 * c - 0.331264 * m + 0.5 * yy;
      case 2: return 0.5 * c - 0.418688 * m - 0.081312 * yy;
      default: return 127 - inks[at + 3];
    }
  };
  // One MCU covers 8f x 8f pixels: f x f blocks each of Y and K, one each
  // of Cb and Cr whose samples average f x f pixels.
  const mcu = 8 * f;
  for (let my = 0; my < height; my += mcu) {
    for (let mx = 0; mx < width; mx += mcu) {
      for (const [component, table] of [[0, 0], [1, 1], [2, 1], [3, 0]] as const) {
        const scale = component === 1 || component === 2 ? f : 1;
        for (let by = 0; by < mcu; by += 8 * scale) for (let bx = 0; bx < mcu; bx += 8 * scale) {
          for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
            let sum = 0;
            for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++)
              sum += sample(mx + bx + x * scale + dx, my + by + y * scale + dy, component);
            block[y * 8 + x] = sum / (scale * scale);
          }
          encodeBlock(component, table);
        }
      }
    }
  }
  out.flush();
  out.word(0xffd9);
  return out.bytes.subarray(0, out.length);
}
