import { test } from "node:test";
import assert from "node:assert/strict";
import { MedianFilter2D, OneEuro, FixationDetector, PROFILES } from "../js/gaze/filters.js";
import { fitAffine, applyCorrection, pairFromSamples } from "../js/gaze/correction.js";
import { createGazePipeline } from "../js/gaze/pipeline.js";

// Deterministic noise so the tests never flake.
function rng(seed = 7) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296 - 0.5;
  };
}
const std = (xs) => {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length);
};

test("median filter removes a single spike but keeps a saccade's edge sharp", () => {
  const f = new MedianFilter2D(5);
  const out = [100, 100, 100, 900, 100, 100].map((x) => f.push(x, 0).x);
  assert.ok(Math.max(...out) === 100, "spike removed");
  const g = new MedianFilter2D(5);
  const step = [0, 0, 0, 500, 500, 500, 500].map((x) => g.push(x, 0).x);
  assert.equal(step.at(-1), 500, "step arrives");
});

test("One Euro (webcam profile) calms a still, jittery eye and still follows a fast jump", () => {
  const noise = rng(3);
  const f = new OneEuro(PROFILES.webgazer);
  const dt = 1 / 30;
  const raw = [], out = [];
  for (let i = 0; i < 90; i++) {
    const x = 500 + noise() * 120;
    raw.push(x);
    out.push(f.filter(x, dt));
  }
  assert.ok(std(out.slice(30)) < std(raw.slice(30)) * 0.45, "jitter cut by more than half");
  let t = 0;
  let y = 0;
  while (Math.abs(y - 900) > 40 && t < 2) {
    y = f.filter(900 + noise() * 120, dt);
    t += dt;
  }
  assert.ok(t < 0.6, `reached the new spot in ${Math.round(t * 1000)} ms`);
});

test("a fixation ends when the eye lands elsewhere, not on one stray sample", () => {
  const det = new FixationDetector({ dispersionPx: 120, minDurationMs: 100 });
  const noise = rng(5);
  let closed = null;
  let t = 0;
  for (; t < 400; t += 33) closed = det.push(t, 300 + noise() * 40, 200 + noise() * 40) || closed;
  assert.equal(closed, null);
  assert.equal(det.push(t, 900, 650), null, "one stray sample is noise");
  t += 33;
  for (; t < 560; t += 33) closed = det.push(t, 300 + noise() * 40, 200 + noise() * 40) || closed;
  assert.equal(closed, null, "the look carries on after the stray sample");
  det.push(t, 1100, 700);
  closed = det.push(t + 33, 1105, 702);
  assert.ok(closed, "fixation closed by the saccade");
  assert.ok(Math.abs(closed.x - 300) < 15 && Math.abs(closed.y - 200) < 15);
  assert.ok(closed.duration >= 300);
});

test("affine correction learns WebGazer's gain and offset from a look-only sweep", () => {
  const noise = rng(11);
  const targets = [
    [720, 450],
    [216, 162],
    [1224, 162],
    [216, 738],
    [1224, 738],
  ];
  // WebGazer-like systematic error: wrong gain, constant offset, worse in Y.
  const pairs = targets.map(([x, y]) => ({
    pred: { x: (x - 60) / 1.25 + noise() * 10, y: (y + 90) / 0.7 + noise() * 10 },
    actual: { x, y },
  }));
  const fit = fitAffine(pairs);
  assert.ok(fit, "fit adopted");
  assert.ok(fit.accuracyAfter < fit.accuracyBefore / 4, `error ${fit.accuracyBefore.toFixed(0)} -> ${fit.accuracyAfter.toFixed(0)} px`);
  const c = applyCorrection(fit.correction, pairs[0].pred.x, pairs[0].pred.y);
  assert.ok(Math.hypot(c.x - 720, c.y - 450) < 25);
});

test("affine correction refuses mirrored, frozen or too-small sweeps", () => {
  const mirrored = [0, 1, 2, 3, 4].map((i) => ({ pred: { x: 1000 - i * 200, y: i * 100 }, actual: { x: i * 200, y: i * 100 } }));
  assert.equal(fitAffine(mirrored).correction, null, "negative gain = garbage");
  const frozen = [0, 1, 2, 3].map((i) => ({ pred: { x: 500, y: 300 }, actual: { x: i * 200, y: i * 100 } }));
  assert.equal(fitAffine(frozen).correction, null);
  assert.equal(fitAffine(mirrored.slice(0, 2)).correction, null, "two points are not enough");
});

test("pipeline: a still gaze holds steady, a look elsewhere arrives quickly, a dropout holds", () => {
  const noise = rng(21);
  const p = createGazePipeline({ profile: "webgazer" });
  let out;
  let t = 0;
  for (; t < 1500; t += 33) out = p.push(t, 500 + noise() * 140, 400 + noise() * 140);
  const settled = [];
  for (; t < 2500; t += 33) settled.push(p.push(t, 500 + noise() * 140, 400 + noise() * 140));
  assert.ok(std(settled.map((o) => o.x)) < 12 && std(settled.map((o) => o.y)) < 12, "steady while fixating");
  assert.ok(settled.at(-1).fixating, "knows it is a fixation");

  const start = t;
  do {
    out = p.push(t, 1200 + noise() * 140, 250 + noise() * 140);
    t += 33;
  } while (Math.hypot(out.x - 1200, out.y - 250) > 60 && t - start < 2000);
  assert.ok(t - start < 450, `arrived in ${t - start} ms`);

  const before = p.current(t);
  const held = p.current(t + 800);
  assert.equal(held.x, before.x, "no samples: hold the last place");
  assert.equal(held.y, before.y);
  assert.equal(held.tracking, false, "and say tracking is lost");
});

test("a validation node turns a burst of raw gaze into one pair, ignoring a blink", () => {
  const target = { x: 300, y: 200 };
  const burst = [
    { x: 340, y: 260 }, { x: 352, y: 248 }, { x: 345, y: 255 },
    { x: 20, y: 900 }, // blink: WebGazer throws the point across the screen
    { x: 348, y: 251 }, { x: 343, y: 258 },
  ];
  const pair = pairFromSamples(burst, target);
  assert.deepEqual(pair.actual, target);
  assert.ok(Math.abs(pair.pred.x - 345) <= 3, `x ${pair.pred.x}`);
  assert.ok(Math.abs(pair.pred.y - 255) <= 3, `y ${pair.pred.y}`);
  assert.equal(pairFromSamples(burst.slice(0, 2), target), null, "two samples are not enough");
});

test("a long still look with webcam noise stays one steady fixation", () => {
  // WebGazer-level scatter (sd ~65 px) for 8 s: the pointer must not wander or jump.
  const noise = rng(33);
  const p = createGazePipeline({ profile: "webgazer" });
  const outs = [];
  for (let t = 0; t < 8000; t += 33) outs.push(p.push(t, 640 + noise() * 225, 360 + noise() * 225));
  const late = outs.filter((o) => o.t >= 2000);
  assert.ok(std(late.map((o) => o.x)) < 8 && std(late.map((o) => o.y)) < 8, "steady");
  let worstStep = 0;
  for (let i = 1; i < late.length; i++) {
    worstStep = Math.max(worstStep, Math.hypot(late[i].x - late[i - 1].x, late[i].y - late[i - 1].y));
  }
  assert.ok(worstStep < 15, `no jumps while still (worst ${worstStep.toFixed(1)} px)`);
  assert.ok(late.filter((o) => o.fixating).length / late.length > 0.95, "one fixation, not many");
});
