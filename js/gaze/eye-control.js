/**
 * Eye control: webcam gaze drives the face instead of the cursor.
 *
 * WebGazer (raw, ~30 Hz, ±150 px) → PetrifEye pipeline (affine correction,
 * median, One Euro, fixation pull, velocity lead) → onGaze(clientX, clientY),
 * the same entry point the cursor uses.
 *
 * Raw samples have exactly one consumer at a time: the calibration sweep
 * while it samples, otherwise the pipeline.
 */
import { createWebGazerSource } from "./webgazer-source.js";
import { createGazePipeline } from "./pipeline.js";
import { calibrate } from "./calibration.js";

const LOST_AFTER_MS = 1200;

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
    if (calibrating) return;
    const now = performance.now();
    lastSampleAt = now;
    const out = pipeline.push(now, raw.x, raw.y);
    dot.style.transform = `translate(${out.x}px, ${out.y}px)`;
    onGaze(out.x, out.y);
  };

  let controller = null;
  let stopped = false;
  let accuracy = "Eyes";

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
    document.body.classList.remove("eye-gaze-calibrating");
  };

  const exit = (reason) => {
    stop();
    onExit(reason);
  };

  const onKey = (e) => {
    if (e.key === "Escape" && calibrating) exit("Calibration cancelled. Using the cursor.");
  };

  async function runCalibration() {
    calibrating = true;
    hud.hidden = true;
    controller = new AbortController();
    document.body.classList.add("eye-gaze-calibrating");
    source.forget();
    source.setPreviewVisible(true);
    try {
      const fit = await calibrate({
        layer,
        source,
        setRawSink: (sink) => (rawSink = sink),
        signal: controller.signal,
      });
      pipeline.setCorrection(fit.correction);
      pipeline.reset();
      accuracy = accuracyText(fit);
      stateEl.textContent = accuracy;
      showNotice(
        root,
        Number.isFinite(fit.accuracyBefore)
          ? `${accuracy}. Look around: she follows your eyes.`
          : "The camera could not see your face well. Face it in good light, then Recalibrate.",
        6000
      );
    } catch (err) {
      if (err?.name !== "AbortError") exit("Calibration failed. Using the cursor.");
      return;
    } finally {
      calibrating = false;
      document.body.classList.remove("eye-gaze-calibrating");
    }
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

  // Face lost (looked away, left, too dark): say so; the face holds still.
  const watchdog = setInterval(() => {
    if (calibrating || stopped) return;
    const lost = performance.now() - lastSampleAt > LOST_AFTER_MS;
    hud.classList.toggle("is-lost", lost);
    stateEl.textContent = lost ? "Looking for your face…" : accuracy;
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
