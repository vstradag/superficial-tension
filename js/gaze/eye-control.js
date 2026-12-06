/**
 * Eye control: webcam gaze drives the face instead of the cursor.
 *
 * WebGazer (raw, ~30 Hz, ±150 px) → PetrifEye pipeline (affine correction,
 * median, One Euro, fixation pull, velocity lead) → onGaze(clientX, clientY),
 * the same entry point the cursor uses.
 *
 * Raw samples have exactly one consumer at a time: the calibration sweep
 * while it samples, otherwise the pipeline.
 *
 * A calibration holds only for the view it was made in (WebGazer maps eye
 * images to positions in this view). If the view changes, e.g. full screen
 * ends, calibration restarts, or live gaze pauses until the view is back or
 * the visitor recalibrates.
 */
import { createWebGazerSource } from "./webgazer-source.js";
import { createGazePipeline } from "./pipeline.js";
import { calibrate, readyStep } from "./calibration.js";
import { requestFullscreenBestEffort } from "../fullscreen.js";

const LOST_AFTER_MS = 1200;
const ROUGH_PX = 200;
const VIEW_CHANGED = "view-changed";

/** Size and screen position of this page's view. */
const viewKey = () => `${window.innerWidth}x${window.innerHeight}@${window.screenX},${window.screenY}`;

/** Short message at the bottom of the piece. */
export function showNotice(root, text, ms = 4200) {
  let el = root.querySelector(".eye-gaze-notice");
  if (!el) {
    el = document.createElement("p");
    el.className = "eye-gaze-notice";
    el.setAttribute("role", "status");
    root.appendChild(el);
  }
  el.textContent = text;
  el.classList.add("is-visible");
  clearTimeout(el._hide);
  el._hide = setTimeout(() => el.classList.remove("is-visible"), ms);
}

function hudMarkup() {
  return `
    <span class="eye-gaze-hud__state" data-hud-state>Eyes</span>
    <button type="button" data-hud="recalibrate">Recalibrate</button>
    <button type="button" data-hud="dot" aria-pressed="false">Show gaze</button>
    <button type="button" data-hud="camera" aria-pressed="false">Camera</button>
    <button type="button" data-hud="cursor">Use cursor</button>`;
}

const accuracyText = (fit) =>
  Number.isFinite(fit.accuracyAfter) ? `Eyes · ±${Math.round(fit.accuracyAfter)} px` : "Eyes · accuracy unknown";

function calibrationNotice(fit, accuracy) {
  if (!Number.isFinite(fit.accuracyBefore)) {
    return "The camera could not see your face well. Face it in good light, then Recalibrate.";
  }
  if (fit.accuracyAfter > ROUGH_PX) {
    return `${accuracy}: rough. Recalibrate with your face centred and your head still.`;
  }
  return `${accuracy}. Look around: she follows your eyes.`;
}

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

/**
 * @param {{
 *   root: HTMLElement,
 *   onGaze: (clientX: number, clientY: number) => void,
 *   onExit: (reason: string) => void,   back to the cursor (already stopped)
 * }} opts
 * @returns {Promise<{ stop: () => void }>} rejects with a readable message if
 *   the camera cannot start; the caller stays on the cursor.
 */
export async function startEyeControl({ root, onGaze, onExit }) {
  const source = createWebGazerSource();
  const pipeline = createGazePipeline({ profile: "webgazer" });
  let rawSink = null;
  let calibrating = false;
  let lastSampleAt = 0;
  /** The view the current calibration was made in (null: none yet). */
  let calibratedView = null;
  const viewOk = () => viewKey() === calibratedView;

  const dot = document.createElement("div");
  dot.className = "eye-gaze-dot";
  dot.hidden = true;
  const layer = document.createElement("div");
  layer.className = "eye-gaze-cal";
  layer.hidden = true;
  const hud = document.createElement("div");
  hud.className = "eye-gaze-hud";
  hud.hidden = true;
  hud.innerHTML = hudMarkup();
  root.append(dot, layer, hud);
  const stateEl = hud.querySelector("[data-hud-state]");

  const onSample = (raw) => {
    if (rawSink) return rawSink(raw);
    if (calibrating || !viewOk()) return; // a calibration from another view would point her wrong
    const now = performance.now();
    lastSampleAt = now;
    const out = pipeline.push(now, raw.x, raw.y);
    dot.style.transform = `translate(${out.x}px, ${out.y}px)`;
    onGaze(out.x, out.y);
  };

  let controller = null;
  let stopped = false;
  let accuracy = "Eyes";
  let warnedView = false;

  const clearBodyState = () => document.body.classList.remove("eye-gaze-setting-up", "eye-gaze-calibrating");

  const stop = () => {
    if (stopped) return;
    stopped = true;
    controller?.abort();
    clearInterval(watchdog);
    window.removeEventListener("keydown", onKey);
    source.stop();
    dot.remove();
    layer.remove();
    hud.remove();
    clearBodyState();
  };

  const exit = (reason) => {
    stop();
    onExit(reason);
  };

  // Outside full screen, Esc leaves calibration. In full screen the browser
  // takes Esc to end full screen; that view change restarts calibration.
  const onKey = (e) => {
    if (e.key === "Escape" && calibrating) exit("Calibration cancelled. Using the cursor.");
  };
  layer.addEventListener("click", (e) => {
    if (e.target instanceof Element && e.target.closest('[data-action="cursor"]')) {
      exit("Using the cursor. The camera is off.");
    }
  });

  /** One attempt: set-up step, full screen, settle, dots in that one view. */
  async function attempt(message) {
    controller = new AbortController();
    const { signal } = controller;
    document.body.classList.add("eye-gaze-setting-up");
    await readyStep(layer, message, signal);
    document.body.classList.remove("eye-gaze-setting-up");
    layer.innerHTML = "";
    await requestFullscreenBestEffort(); // from the Start click; refused is fine
    await new Promise((r) => setTimeout(r, 450));
    await nextFrame();
    if (signal.aborted) throw signal.reason;

    const view = viewKey();
    const onResize = () => {
      if (viewKey() !== view) controller.abort(VIEW_CHANGED);
    };
    window.addEventListener("resize", onResize);
    document.body.classList.add("eye-gaze-calibrating");
    source.forget();
    try {
      const fit = await calibrate({ layer, source, setRawSink: (sink) => (rawSink = sink), signal });
      return { fit, view };
    } finally {
      window.removeEventListener("resize", onResize);
      document.body.classList.remove("eye-gaze-calibrating");
    }
  }

  async function runCalibration() {
    calibrating = true;
    hud.hidden = true;
    source.setPreviewVisible(true);
    let message = "";
    let result = null;
    try {
      while (!result) {
        try {
          result = await attempt(message);
        } catch (err) {
          if (err !== VIEW_CHANGED || stopped) throw err;
          message = "The view changed (for example full screen ended), so calibration starts again in this view.";
        }
      }
    } catch (err) {
      if (!stopped) exit("Calibration failed. Using the cursor.");
      return;
    } finally {
      calibrating = false;
      clearBodyState();
    }
    const { fit, view } = result;
    calibratedView = view;
    warnedView = false;
    pipeline.setCorrection(fit.correction);
    pipeline.reset();
    accuracy = accuracyText(fit);
    stateEl.textContent = accuracy;
    showNotice(root, calibrationNotice(fit, accuracy), 6500);
    source.setPreviewVisible(false);
    hud.querySelector('[data-hud="camera"]').setAttribute("aria-pressed", "false");
    hud.hidden = false;
    lastSampleAt = performance.now();
  }

  hud.addEventListener("click", (e) => {
    const btn = e.target instanceof Element ? e.target.closest("[data-hud]") : null;
    if (!btn) return;
    const pressed = btn.getAttribute("aria-pressed") !== "true";
    switch (btn.getAttribute("data-hud")) {
      case "recalibrate":
        runCalibration();
        break;
      case "dot":
        btn.setAttribute("aria-pressed", String(pressed));
        dot.hidden = !pressed;
        break;
      case "camera":
        btn.setAttribute("aria-pressed", String(pressed));
        source.setPreviewVisible(pressed);
        break;
      case "cursor":
        exit("Using the cursor. The camera is off.");
        break;
    }
  });

  // Say what holds her still: a changed view, or a face the camera lost.
  const watchdog = setInterval(() => {
    if (calibrating || stopped || calibratedView === null) return;
    const moved = !viewOk();
    if (moved && !warnedView) {
      warnedView = true;
      showNotice(root, "The view changed, so the calibration no longer fits. Go back to full screen or Recalibrate.", 7000);
    }
    if (!moved) warnedView = false;
    const lost = !moved && performance.now() - lastSampleAt > LOST_AFTER_MS;
    hud.classList.toggle("is-lost", moved || lost);
    stateEl.textContent = moved ? "View changed · Recalibrate" : lost ? "Looking for your face…" : accuracy;
  }, 250);

  window.addEventListener("keydown", onKey);

  try {
    await source.start(onSample);
  } catch (err) {
    stop();
    throw err;
  }
  await runCalibration();
  return { stop };
}
