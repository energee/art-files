// profile-gamut.test.ts — gamutFor (src/profileGamut.ts) shares one map per
// stored profile. A storage event re-reads settings and mints a new
// { id, name } object for the same profile (review #860 profileGamut.ts:9).
import { expect, it, vi } from "vitest";

vi.mock("../src/printerProfiles", () => ({ readPrinterProfile: vi.fn(async () => ({ name: "Press.icc", bytes: new Uint8Array() })) }));
vi.mock("../src/printerGamut", () => ({ createPrinterGamut: vi.fn(() => ({})) }));

import { gamutFor } from "../src/profileGamut";
import { readPrinterProfile } from "../src/printerProfiles";

it("reuses the map for an equal selection and rebuilds for a replacement", async () => {
  const first = gamutFor({ id: "a", name: "Press.icc" });
  expect(gamutFor({ id: "a", name: "Press.icc" })).toBe(first);
  await first;
  expect(gamutFor({ id: "b", name: "Press.icc" })).not.toBe(first);
  expect(readPrinterProfile).toHaveBeenCalledTimes(2);
});
