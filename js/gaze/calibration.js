/**
 * Calibration, after PetrifEye's gaze-controller.js:
 *  0. Set-up: centre the face in the camera box. Its click is also the user
 *     gesture full screen needs, so the dots appear in the final view.
 *  1. Click calibration: look at each of 3×3 points and click it a few times.
 *     WebGazer trains its ridge regression on those clicks.
 *  2. Look-only validation: five points the model never trained on. Their
 *     median raw gaze fits the per-axis affine correction and gives the only
 *     honest accuracy number.
 *
 * WebGazer maps eye images to positions in this page's view, so the whole
 * calibration must happen in one view: the caller aborts it if the view
 * changes.
 */
import { fitAffine, pairFromSamples } from "./correction.js";

const GRID = 3;
const CLICKS_PER_POINT = 5; // as in WebGazer's own calibration demo
const VALIDATION_POINTS = [
  { fx: 0.5, fy: 0.5 },
  { fx: 0.15, fy: 0.18 },
  { fx: 0.85, fy: 0.18 },
  { fx: 0.15, fy: 0.82 },
  { fx: 0.85, fy: 0.82 },
];
const VALIDATION_INTRO_MS = 1800; // read the instruction, then it fades
const SETTLE_MS = 650; // the eye lands and WebGazer's Kalman filter catches up
const SAMPLE_MS = 950;

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const id = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(id), reject(signal.reason)), { once: true });
  });
}

function clicksOn(button, count, onClick, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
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
    signal.addEventListener("abort", () => (button.removeEventListener("click", handle), reject(signal.reason)), {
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

const cursorButton = `<button type="button" class="eye-gaze-cal__cursor" data-action="cursor">Use the cursor</button>`;

/**
 * Step 0. Resolves when the visitor clicks Start (call full screen right
 * after). "Use the cursor" is handled by the caller via [data-action].
 * @param {HTMLElement} layer
 * @param {string} message  why we are here again, or ""
 * @param {AbortSignal} signal
 */
export function readyStep(layer, message, signal) {
  layer.hidden = false;
  layer.innerHTML = `
    <div class="eye-gaze-ready" role="dialog" aria-labelledby="eyeGazeReadyTitle">
      <p id="eyeGazeReadyTitle" class="eye-gaze-ready__title">Set up the eye tracker</p>
      <p class="eye-gaze-ready__text">Centre your face in the box of the camera view, about an arm’s length from the screen, with light on your face. From now on keep your head still and move only your eyes.</p>
      <p class="eye-gaze-ready__msg" hidden></p>
      <div class="eye-gaze-ready__actions">
        <button type="button" class="eye-gaze-ready__start">Start calibration</button>
        ${cursorButton}
      </div>
    </div>`;
  const msg = layer.querySelector(".eye-gaze-ready__msg");
  if (message) {
    msg.textContent = message;
    msg.hidden = false;
  }
  const start = layer.querySelector(".eye-gaze-ready__start");
  start.focus({ preventScroll: true });
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    start.addEventListener("click", () => resolve(), { once: true });
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

/**
 * Steps 1 and 2.
 * @param {{
 *   layer: HTMLElement,                 full-viewport overlay to draw in
 *   source: ReturnType<import("./webgazer-source.js").createWebGazerSource>,
 *   setRawSink: (sink: ((s: {x:number,y:number}) => void) | null) => void,
 *   signal: AbortSignal,
 * }} opts
 * @returns {Promise<ReturnType<typeof fitAffine>>} rejects with signal.reason on abort.
 */
export async function calibrate({ layer, source, setRawSink, signal }) {
  layer.hidden = false;
  layer.innerHTML = `
    <p class="eye-gaze-cal__status" aria-live="polite"></p>
    <button type="button" class="eye-gaze-cal__dot"><span class="visually-hidden">Calibration point</span></button>
    ${cursorButton}`;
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

    // 2. Look-only validation. The instruction shows first, then fades, so
    // the eyes stay on the points instead of reading.
    const pairs = [];
    dot.hidden = true;
    status.textContent = "Now just look at each point until it fills. Do not click.";
    await wait(VALIDATION_INTRO_MS, signal);
    status.classList.add("is-quiet");
    dot.hidden = false;
    dot.classList.add("is-passive");
    dot.style.setProperty("--fill-ms", `${SETTLE_MS + SAMPLE_MS}ms`);
    for (let i = 0; i < VALIDATION_POINTS.length; i++) {
      const pt = VALIDATION_POINTS[i];
      status.textContent = `Just look · ${i + 1}/${VALIDATION_POINTS.length}`;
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
