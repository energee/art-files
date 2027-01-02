import { describe, expect, it } from "vitest";
import { WIDTHS, encodeCode128, validateCode128 } from "../src/code128";

describe("Code 128", () => {
  it("validates printable ASCII, rejects empty and control chars", () => {
    expect(validateCode128("BEER-123").ok).toBe(true);
    expect(validateCode128("").ok).toBe(false);
    expect(validateCode128("a\tb").ok).toBe(false);
  });
  it("widths table is 107 unique entries, each summing to 11 modules", () => {
    expect(WIDTHS).toHaveLength(107);
    expect(new Set(WIDTHS).size).toBe(107);
    for (const w of WIDTHS)
      expect([...w].reduce((a, b) => a + +b, 0)).toBe(11);
  });
  it("structure: start + data + check + stop module count", () => {
    const { modules, guards } = encodeCode128("AB");
    // start(11) + 2 data(22) + check(11) + stop(13) = 57
    expect(modules).toHaveLength(57);
    expect(guards).toEqual([]);
  });
  it("all-digit even-length payloads use code set C (shorter)", () => {
    expect(encodeCode128("123456").modules.length)
      .toBeLessThan(encodeCode128("12345A").modules.length);
  });
  it("encodes the weighted checksum, not just the changed data symbols", () => {
    // ISO Code 128 / Wikipedia widths: Start B=104, A=33, B=34, C=35.
    // AB: (104 + 33 + 2*34) mod 103 = 102, widths 411131.
    // AC: (104 + 33 + 2*35) mod 103 = 1, widths 222122.
    // Isolate the 11-module checksum immediately before the 13-module stop.
    expect(encodeCode128("AB").modules.slice(-24, -13)).toBe("11110101110");
    expect(encodeCode128("AC").modules.slice(-24, -13)).toBe("11001101100");
  });
  it("matches a published reference encoding", () => {
    // Source: Wikipedia "Code 128" article, "Check digit calculation" section,
    // worked example for the alphanumeric string "PJJ123C" (adapted from the
    // article's Code Set A walkthrough to Code Set B, which this encoder
    // uses — Start Code B = 104 instead of Start Code A = 103; all other
    // symbol values are identical between sets A and B for these printable
    // ASCII characters). Check digit recomputed for Start B: 104 + 1*48 +
    // 2*42 + 3*42 + 4*17 + 5*18 + 6*19 + 7*35 = 879; 879 mod 103 = 55.
    // Full module pattern independently assembled from the same article's
    // "Bar code widths" table (values 104, 48, 42, 42, 17, 18, 19, 35, 55)
    // plus its 7-width "Stop pattern (7 bars/spaces)" row (2331112, 13
    // modules): https://en.wikipedia.org/wiki/Code_128
    expect(encodeCode128("PJJ123C").modules).toBe(
      "1101001000011101110110101101110001011011100010011100110110011100101100101110010001000110111010001101100011101011",
    );
  });
  it("matches a hand-derived code-set-C reference encoding", () => {
    // Derived independently of the encoder, straight from this file's own
    // WIDTHS table (transcribed from the Wikipedia "Code 128" article) and
    // the article's Code Set C rules: an all-digit payload starts with
    // Start Code C (symbol 105), each digit pair is its own value, and the
    // check digit is (start + sum(position * value)) mod 103.
    // Payload "123456" -> pairs 12, 34, 56.
    // Check = 105 + 1*12 + 2*34 + 3*56 = 105 + 12 + 68 + 168 = 353;
    // 353 mod 103 = 44.
    // Symbols: [105, 12, 34, 56, 44], widths from WIDTHS:
    // 105 -> 211232, 12 -> 112232, 34 -> 131123, 56 -> 331121, 44 -> 132131,
    // plus the 7-width Stop pattern 2331112 (13 modules).
    expect(encodeCode128("123456").modules).toBe(
      "11010011100101100111001000101100011100010110100011011101100011101011",
    );
  });
});
