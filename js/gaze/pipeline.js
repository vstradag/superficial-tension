import { FixationDetector, MedianFilter2D, OneEuro, PROFILES } from "./filters.js";
import { applyCorrection } from "./correction.js";

const MAX_LEAD_PX = 90;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * Raw gaze samples (page pixels) -> a pointer that is steady while the eye
 * rests and quick when it jumps:
 *
 *   correction -> spike median -> One Euro -> velocity lead -> settle onto
 *   the current fixation's centre -> hold through dropouts.
 *
 * Pure: no DOM, so it runs (and is tested) in Node.
 */
export function createGazePipeline({ profile = "webgazer", correction = null, maxGapMs = 250 } = {}) {
  const prof = PROFILES[profile];
  let corr = correction;
  let median, fx, fy, fixations, lastT, out;

  const reset = () => {
    median = new MedianFilter2D(prof.medianSize);
    fx = new OneEuro(prof);
    fy = new OneEuro(prof);
    fixations = new FixationDetector({ dispersionPx: prof.dispersionPx, minDurationMs: 100, maxGapMs });
    lastT = null;
    out = null;
  };
  reset();

  return {
    setCorrection(c) {
      corr = c;
    },
    reset,
    /** One raw sample at time t (ms). Returns the pointer to use now. */
    push(t, rawX, rawY) {
      if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) return this.current(t);
      const gap = lastT === null ? Infinity : t - lastT;
      if (gap > maxGapMs) {
        // Back from a stall: start where the gaze is now, not from the stale point.
        const keep = out;
        reset();
        out = keep;
      }
      const dt = lastT === null ? 1 / 30 : Math.max(0.001, (t - lastT) / 1000);
      lastT = t;

      const c = applyCorrection(corr, rawX, rawY);
      const m = median.push(c.x, c.y);
      let x = fx.filter(m.x, dt);
      let y = fy.filter(m.y, dt);

      // Steadiness: while the filtered gaze stays in a fixation, settle onto
      // its centre (the mean of the whole fixation is far calmer than any one
      // sample); a saccade breaks the fixation and releases the pull at once.
      fixations.push(t, x, y);
      const fix = fixations.current();
      if (fix) {
        const k = clamp((fix.duration - 60) / 260, 0, 0.9);
        x += (fix.x - x) * k;
        y += (fix.y - y) * k;
      }

      // Lead along the eye's own velocity to pay back pipeline latency, only
      // once it clearly moves faster than its noise, and capped.
      const vx = fx.velocity();
      const vy = fy.velocity();
      const speed = Math.hypot(vx, vy);
      const tLead = prof.leadFloor > 0 ? clamp((speed - prof.leadFloor) / prof.leadFloor, 0, 1) : 1;
      const lead = (prof.leadMs / 1000) * tLead * tLead * (3 - 2 * tLead);
      let lx = vx * lead;
      let ly = vy * lead;
      const mag = Math.hypot(lx, ly);
      if (mag > MAX_LEAD_PX) {
        lx *= MAX_LEAD_PX / mag;
        ly *= MAX_LEAD_PX / mag;
      }

      out = { x: x + lx, y: y + ly, fixating: Boolean(fix), tracking: true, t };
      return out;
    },
    /** The pointer at time `now`: the last one, marked as held after a dropout. */
    current(now) {
      if (!out) return null;
      return now - out.t > maxGapMs ? { ...out, tracking: false } : out;
    },
  };
}
