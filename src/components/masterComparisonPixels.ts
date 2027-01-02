/** Mark actual changed pixels, including alpha, without treating invisible RGB as art.
 * Inputs and output share an unscaled, top-left-aligned raster coordinate system. */
export function highlightPixelDifferences(before: Uint8ClampedArray, after: Uint8ClampedArray, output: Uint8ClampedArray): number {
  let changed = 0;
  for (let i = 0; i < before.length; i += 4) {
    const alphaBefore = before[i + 3];
    const alphaAfter = after[i + 3];
    let delta = Math.abs(alphaBefore - alphaAfter);
    for (let channel = 0; channel < 3; channel++) {
      delta = Math.max(delta, Math.abs(before[i + channel] * alphaBefore - after[i + channel] * alphaAfter) / 255);
    }
    if (delta > 0) changed++;
    output[i] = 255;
    output[i + 1] = 0;
    output[i + 2] = 255;
    // Even a one-level change must remain inspectable; stronger changes are brighter.
    output[i + 3] = delta > 0 ? Math.max(96, Math.round(delta)) : 0;
  }
  return changed;
}
