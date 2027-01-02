import { separateProof } from "./proofSeparations";
import type { ProcessInk } from "./artworkComparison";

self.onmessage = async ({ data }: MessageEvent<{ bytes: Uint8Array; ink: ProcessInk }>) => {
  try {
    const result = await separateProof(data.bytes, data.ink);
    self.postMessage(result, "bytes" in result ? { transfer: [result.bytes.buffer] } : undefined);
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
