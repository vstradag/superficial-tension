/**
 * Calibration, after PetrifEye's gaze-controller.js:
 *  1. Click calibration: look at each of 3×3 points and click it a few times.
 *     WebGazer trains its ridge regression on those clicks.
 *  2. Look-only validation: five points the model never trained on. Their
 *     median raw gaze fits the per-axis affine correction and gives the only
 *     honest accuracy number.
 */
import { fitAffine, pairFromSamples } from "./correction.js";

const GRID = 3;
const CLICKS_PER_POINT = 3;
const VALIDATION_POINTS = [
  { fx: 0.5, fy: 0.5 },
  { fx: 0.15, fy: 0.18 },
  { fx: 0.85, fy: 0.18 },
  { fx: 0.15, fy: 0.82 },
  { fx: 0.85, fy: 0.82 },
];
const SETTLE_MS = 550; // let the eye land before believing anything
const SAMPLE_MS = 950;

const aborted = () => new DOMException("Calibration cancelled", "AbortError");

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(aborted());
    const id = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(id), reject(aborted())), { once: true });
  });
}

function clicksOn(button, count, onClick, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(aborted());
    let n = 0;
    const handle = (e) => {
      e.preventDefault();
      e.stopPropagation();
      n += 1;
      onClick(n);
      if (n >= count) {
        button.removeEventListener("click", handle);
        resolve();
      }
    };
    button.addEventListener("click", handle);
    signal.addEventListener("abort", () => (button.removeEventListener("click", handle), reject(aborted())), {
      once: true,
    });
  });
}

function gridPoints() {
  const pts = [];
  for (let r = 0; r < GRID; r++) {
    for (let c = 0; c < GRID; c++) pts.push({ fx: (c + 0.5) / GRID, fy: (r + 0.5) / GRID });
  }
  return pts;
}

/**
 * @param {{
 *   layer: HTMLElement,                 full-viewport overlay to draw in
 *   source: ReturnType<import("./webgazer-source.js").createWebGazerSource>,
 *   setRawSink: (sink: ((s: {x:number,y:number}) => void) | null) => void,
 *   signal: AbortSignal,
 * }} opts
 * @returns {Promise<ReturnType<typeof fitAffine>>} rejects with AbortError on cancel.
 */
export async function calibrate({ layer, source, setRawSink, signal }) {
  layer.hidden = false;
  layer.innerHTML = `
    <p class="eye-gaze-cal__status" aria-live="polite"></p>
    <button type="button" class="eye-gaze-cal__dot"><span class="visually-hidden">Calibration point</span></button>
    <p class="eye-gaze-cal__esc">Esc returns to the cursor</p>`;
  const status = layer.querySelector(".eye-gaze-cal__status");
  const dot = /** @type {HTMLButtonElement} */ (layer.querySelector(".eye-gaze-cal__dot"));
  const place = (pt) => {
    dot.style.left = `${pt.fx * window.innerWidth}px`;
    dot.style.top = `${pt.fy * window.innerHeight}px`;
  };

  try {
    // 1. Click calibration.
    source.learnFromMouse(true);
    const points = gridPoints();
    for (let i = 0; i < points.length; i++) {
      status.textContent = `Look at the point and click it ${CLICKS_PER_POINT} times · ${i + 1}/${points.length}`;
      dot.classList.remove("is-passive");
      dot.style.setProperty("--p", "0");
      place(points[i]);
      dot.focus({ preventScroll: true });
      await clicksOn(
        dot,
        CLICKS_PER_POINT,
        (n) => {
          const r = dot.getBoundingClientRect();
          source.recordCalibrationClick(r.left + r.width / 2, r.top + r.height / 2);
          dot.style.setProperty("--p", String(n / CLICKS_PER_POINT));
        },
        signal
      );
    }
    source.learnFromMouse(false);

    // 2. Look-only validation.
    const pairs = [];
    dot.classList.add("is-passive");
    dot.style.setProperty("--fill-ms", `${SETTLE_MS + SAMPLE_MS}ms`);
    for (let i = 0; i < VALIDATION_POINTS.length; i++) {
      const pt = VALIDATION_POINTS[i];
      status.textContent = `Now just look, do not click · ${i + 1}/${VALIDATION_POINTS.length}`;
      place(pt);
      dot.classList.remove("is-filling");
      void dot.offsetWidth; // restart the fill animation
      dot.classList.add("is-filling");
      await wait(SETTLE_MS, signal);
      const samples = [];
      setRawSink((s) => samples.push(s));
      await wait(SAMPLE_MS, signal);
      setRawSink(null);
      const pair = pairFromSamples(samples, { x: pt.fx * window.innerWidth, y: pt.fy * window.innerHeight });
      if (pair) pairs.push(pair);
    }
    return fitAffine(pairs);
  } finally {
    setRawSink(null);
    source.learnFromMouse(false);
    layer.hidden = true;
    layer.innerHTML = "";
  }
}
