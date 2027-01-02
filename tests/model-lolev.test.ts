// tests/model-lolev.test.ts — the distributed Lolev master's preset vocabularies.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { unpackMaster } from "../src/model/files";

const { master } = unpackMaster(new Uint8Array(readFileSync(new URL("../masters/lolev.master", import.meta.url))));

// docs/plans/choice-input.md, Task 9. Both lists come back from presets.json
// (deleted 2026-09-04 in aafc163), verbatim — the styles it offered and the
// eight barcode tiers, whose { name, upc } is exactly a Choice.
describe("the shipped vocabularies", () => {
  const choicesOf = (id: string) => master.layers.find((layer) => layer.id === id)?.choices ?? [];

  it("offers the three styles", () => {
    expect(choicesOf("styleLine")).toEqual([
      { value: "Ultra Hopped Ale" },
      { value: "Hazy India Pale Ale" },
      { value: "Hazy Pale Ale" },
    ]);
  });

  it("offers the eight tiers by name, drawing their UPCs", () => {
    const tiers = choicesOf("barcode");
    expect(tiers).toEqual([
      { title: "Tier 1", value: "850051366040" },
      { title: "Tier 2", value: "860009737631" },
      { title: "Tier 3", value: "860009737617" },
      { title: "Tier 4", value: "850051366156" },
      { title: "Tier 5", value: "850051366170" },
      { title: "Tier 6", value: "850051366224" },
      { title: "Tier 7", value: "860009737655" },
      { title: "Tier 8", value: "860009737600" },
    ]);
    // The shipped barcode value is one of them, so opening the master and
    // touching nothing leaves the vocabulary alone.
    const barcode = master.layers.find((layer) => layer.id === "barcode");
    expect(barcode?.kind).toBe("barcode");
    if (barcode?.kind !== "barcode") throw new Error("Expected the shipped barcode layer");
    expect(tiers.some((choice) => choice.value === barcode.value)).toBe(true);
  });
});
