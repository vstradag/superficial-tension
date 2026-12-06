/**
 * Per-axis affine correction of WebGazer's output, ported from PetrifEye
 * (shared/gaze/gaze-controller.js).
 *
 * Much of WebGazer's error is systematic (wrong gain, constant offset, worse
 * in Y). A per-axis least-squares fit removes it, but only when fitted on
 * points the model was NOT trained on: a look-only validation sweep after
 * the click calibration. The same sweep gives the only honest accuracy
 * number.
 */

/** Refuse a fit that rescales an axis beyond this (a sign of garbage data). */
export const GAIN_LIMITS = { min: 0.25, max: 4 };

/** Least squares for actual = a * pred + b, or null when untrustworthy. */
export function fitAxis(pred, actual) {
  const n = pred.length;
  let sp = 0, sa = 0, spp = 0, spa = 0;
  for (let i = 0; i < n; i++) {
    sp += pred[i];
    sa += actual[i];
    spp += pred[i] * pred[i];
    spa += pred[i] * actual[i];
  }
  const denom = n * spp - sp * sp;
  // A frozen tracker puts every prediction on the same value.
  if (Math.abs(denom) < 1e-6) return null;
  const a = (n * spa - sp * sa) / denom;
  const b = (sa - a * sp) / n;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  // Negative gain is a mirrored mapping: never a real correction.
  if (a < GAIN_LIMITS.min || a > GAIN_LIMITS.max) return null;
  return { a, b };
}

export const applyCorrection = (c, x, y) => (c ? { x: c.ax * x + c.bx, y: c.ay * y + c.by } : { x, y });

const rms = (pairs, c) =>
  Math.sqrt(
    pairs.reduce((sum, { pred, actual }) => {
      const p = applyCorrection(c, pred.x, pred.y);
      return sum + (p.x - actual.x) ** 2 + (p.y - actual.y) ** 2;
    }, 0) / pairs.length
  );

/**
 * @param {{ pred: {x:number,y:number}, actual: {x:number,y:number} }[]} pairs
 *   median raw gaze while looking at each validation point, and the point.
 * @returns {{ correction: {ax:number,bx:number,ay:number,by:number}|null, accuracyBefore: number, accuracyAfter: number }}
 *   correction is null (keep the signal as it is) when the sweep is unusable
 *   or the fit would not help.
 */
export function fitAffine(pairs) {
  if (pairs.length < 3) return { correction: null, accuracyBefore: NaN, accuracyAfter: NaN };
  const before = rms(pairs, null);
  const fx = fitAxis(pairs.map((p) => p.pred.x), pairs.map((p) => p.actual.x));
  const fy = fitAxis(pairs.map((p) => p.pred.y), pairs.map((p) => p.actual.y));
  if (!fx || !fy) return { correction: null, accuracyBefore: before, accuracyAfter: before };
  const candidate = { ax: fx.a, bx: fx.b, ay: fy.a, by: fy.b };
  const after = rms(pairs, candidate);
  return after < before
    ? { correction: candidate, accuracyBefore: before, accuracyAfter: after }
    : { correction: null, accuracyBefore: before, accuracyAfter: before };
}

const median = (values) => {
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * One validation node: the raw gaze gathered while the visitor looked at
 * `actual`, reduced to its median so a blink cannot drag it.
 * @returns {{ pred: {x:number,y:number}, actual: {x:number,y:number} } | null}
 *   null when there are too few samples to believe.
 */
export function pairFromSamples(samples, actual, minSamples = 3) {
  if (samples.length < minSamples) return null;
  return {
    pred: { x: median(samples.map((s) => s.x)), y: median(samples.map((s) => s.y)) },
    actual: { x: actual.x, y: actual.y },
  };
}
