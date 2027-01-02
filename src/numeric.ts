// numeric.ts — the one rounding rule the numeric fields and the values they
// persist both have to obey. Deliberately dependency-free: ScrubField hands the
// step's decimals to Base UI's NumberField, and settings.ts and the 3D scene
// read the same rule without pulling a React component in.

/** Decimal places implied by a step (0.005 -> 3, 0.0005 -> 4).
 *
 *  ScrubField's NumberField rounds every typed or dragged value to this, so a drag cannot
 *  accumulate float noise (0.4 + 0.1 = 0.5000000000000001) into a saved config.
 *  Anything that has to PREDICT what a field will hand back — see settings'
 *  displayBleedIn/commitBleedIn — must round the same way off the same step, or
 *  the two disagree about whether a value changed. */
export const decimalsOf = (step: number) => (String(step).split(".")[1] ?? "").length;

/** Match the fields' decimal rounding (nearest, ties away from zero).
 *  A calculation such as 1.005 * 100 can land just below the half. Allow
 *  floating-point noise at the scaled magnitude, not a fixed point offset. */
export function roundDecimal(value: number, digits: number): number {
  const scale = 10 ** digits;
  const scaled = Math.abs(value) * scale;
  if (scaled >= Number.MAX_SAFE_INTEGER) return value;
  const whole = Math.floor(scaled);
  const fraction = scaled - whole;
  // A resize can subtract most of a box before scaling by the remaining
  // ratio. Allow a few lost bits, capped well below one displayed increment.
  const tolerance = Math.min(1e-7, scaled * Number.EPSILON * 16);
  const rounded = fraction >= 0.5 - tolerance ? whole + 1 : whole;
  return (value < 0 && rounded !== 0 ? -rounded : rounded) / scale;
}

export const roundToStep = (value: number, step: number) => roundDecimal(value, decimalsOf(step));

/** The model's precision for positions and sizes, in PDF points: the shipped
 *  masters author to hundredths (24.12, 15.83). The inspector types on it and
 *  a canvas drag lands on it, so both write the same numbers. */
export const PT_STEP = 0.01;

/** A barcode repeats one narrow module across the symbol. */
export const MODULE_STEP_PT = 0.0001;
