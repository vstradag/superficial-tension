/**
 * Gaze signal filters, ported from PetrifEye (vstradag/petrifeye:
 * shared/gaze/gaze-assist.js and shared/gaze/fixations.js) as ES modules.
 *
 * - MedianFilter2D: removes single-sample spikes (blink edges, mis-detected
 *   pupils) without blurring a saccade's edge.
 * - OneEuro: speed-adaptive low-pass (Casiez et al. 2012): heavy smoothing
 *   while the eye is still, almost none while it jumps.
 * - FixationDetector: dispersion-threshold identification (I-DT, Salvucci &
 *   Goldberg 2000), run incrementally.
 */

export class LowPass {
  constructor() {
    this.y = null;
  }
  filter(x, a) {
    this.y = this.y === null ? x : a * x + (1 - a) * this.y;
    return this.y;
  }
}

export class OneEuro {
  /** @param {{ minCutoff: number, beta: number, dCutoff?: number }} p */
  constructor({ minCutoff, beta, dCutoff = 1.0 }) {
    this.minCutoff = minCutoff; // Hz: lower = calmer when still
    this.beta = beta; // speed coefficient: higher = more responsive
    this.dCutoff = dCutoff;
    this.xf = new LowPass();
    this.dxf = new LowPass();
    this.last = null;
  }
  static alpha(cutoff, dt) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }
  filter(x, dt) {
    if (dt <= 0) return this.xf.y === null ? x : this.xf.y;
    const dx = this.last === null ? 0 : (x - this.last) / dt;
    this.last = x;
    const edx = this.dxf.filter(dx, OneEuro.alpha(this.dCutoff, dt));
    const cutoff = this.minCutoff + this.beta * Math.abs(edx);
    return this.xf.filter(x, OneEuro.alpha(cutoff, dt));
  }
  /** Signed smoothed derivative, px/s (noise averages to ~0). */
  velocity() {
    return this.dxf.y || 0;
  }
}

/**
 * Per-input tuning (PetrifEye's sweeps). WebGazer is ~175px / 4.17deg
 * accurate and jittery frame to frame, so it gets the heaviest hand.
 * dispersionPx is for steadiness of control, not for measuring fixations:
 * at WebGazer's precision a still eye wanders ~150px.
 */
export const PROFILES = {
  mouse: { minCutoff: 25.0, beta: 0.01, leadMs: 0, leadFloor: 400, medianSize: 1, dispersionPx: 40 },
  neon: { minCutoff: 0.8, beta: 0.004, leadMs: 55, leadFloor: 500, medianSize: 5, dispersionPx: 60 },
  webgazer: { minCutoff: 0.5, beta: 0.003, leadMs: 90, leadFloor: 1200, medianSize: 7, dispersionPx: 160 },
};

export class MedianFilter2D {
  constructor(size = 5) {
    this.size = size;
    this.xs = [];
    this.ys = [];
  }
  static median(a) {
    const s = a.slice().sort((p, q) => p - q);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  push(x, y) {
    this.xs.push(x);
    this.ys.push(y);
    if (this.xs.length > this.size) {
      this.xs.shift();
      this.ys.shift();
    }
    return { x: MedianFilter2D.median(this.xs), y: MedianFilter2D.median(this.ys) };
  }
  reset() {
    this.xs = [];
    this.ys = [];
  }
}

export class FixationDetector {
  constructor({ dispersionPx = 50, minDurationMs = 100, maxGapMs = 150 } = {}) {
    this.dispersionPx = dispersionPx;
    this.minDurationMs = minDurationMs;
    // A pause longer than this (blink, dropout) ends a fixation.
    this.maxGapMs = maxGapMs;
    this.reset();
  }
  reset() {
    this.win = [];
    this.minX = Infinity;
    this.maxX = -Infinity;
    this.minY = Infinity;
    this.maxY = -Infinity;
  }
  dispersionWith(x, y) {
    return Math.max(this.maxX, x) - Math.min(this.minX, x) + (Math.max(this.maxY, y) - Math.min(this.minY, y));
  }
  recomputeBounds() {
    this.minX = this.minY = Infinity;
    this.maxX = this.maxY = -Infinity;
    for (const s of this.win) {
      this.minX = Math.min(this.minX, s.x);
      this.maxX = Math.max(this.maxX, s.x);
      this.minY = Math.min(this.minY, s.y);
      this.maxY = Math.max(this.maxY, s.y);
    }
  }
  duration() {
    const n = this.win.length;
    return n < 2 ? 0 : this.win[n - 1].t - this.win[0].t;
  }
  asFixation() {
    if (this.duration() < this.minDurationMs) return null;
    let sx = 0;
    let sy = 0;
    for (const s of this.win) {
      sx += s.x;
      sy += s.y;
    }
    const n = this.win.length;
    return { x: sx / n, y: sy / n, start: this.win[0].t, end: this.win[n - 1].t, duration: this.duration(), samples: n };
  }
  /** Feed one sample; returns a fixation that has just ENDED, or null. */
  push(t, x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return this.flush();
    let closed = null;
    const last = this.win[this.win.length - 1];
    if (last && t - last.t > this.maxGapMs) closed = this.flush();
    if (this.win.length && this.dispersionWith(x, y) > this.dispersionPx) {
      const fix = this.asFixation();
      if (fix) {
        closed = fix;
        this.reset();
      } else {
        // Too short to be a fixation: slide the window start forward.
        this.win.push({ t, x, y });
        while (this.win.length > 1) {
          this.recomputeBounds();
          if (this.maxX - this.minX + (this.maxY - this.minY) <= this.dispersionPx) break;
          this.win.shift();
        }
        this.recomputeBounds();
        return closed;
      }
    }
    this.win.push({ t, x, y });
    this.minX = Math.min(this.minX, x);
    this.maxX = Math.max(this.maxX, x);
    this.minY = Math.min(this.minY, y);
    this.maxY = Math.max(this.maxY, y);
    return closed;
  }
  /** The fixation still in progress, or null during a saccade. */
  current() {
    return this.asFixation();
  }
  flush() {
    const fix = this.asFixation();
    this.reset();
    return fix;
  }
}
