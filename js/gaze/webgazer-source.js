/**
 * WebGazer adapter, after PetrifEye's shared/gaze/webgazer-source.js. The only
 * file that touches the global `webgazer`; everything else talks to:
 *
 *   start(onSample)        Promise. Loads WebGazer, asks for the camera, then
 *                          calls onSample({ x, y }) in client pixels for every
 *                          prediction. Rejects with a readable message.
 *   recordCalibrationClick(x, y)
 *                          one labelled training sample (a calibration dot).
 *   learnFromMouse(on)     WebGazer trains on every click and mouse move
 *                          unless told not to. On while calibrating, off after,
 *                          so the validation sweep measures unseen points.
 *   forget()               drop this visitor's training (recalibration).
 *   setPreviewVisible(v)   camera preview + face box; tracking keeps running.
 *   stop()                 stop predicting and switch the camera off.
 */

/** Must match the face_mesh build bundled in vendor/webgazer.js (see vendor/README.md). */
const FACE_MESH_VERSION = "0.4.1633559619";
const FACE_MESH_PATH = `https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh@${FACE_MESH_VERSION}`;
const SCRIPT_URL = new URL("../../vendor/webgazer.js", import.meta.url).href;

let loading = null;

function loadWebGazer() {
  if (window.webgazer) return Promise.resolve(window.webgazer);
  loading ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT_URL;
    script.async = true;
    script.onload = () =>
      window.webgazer
        ? resolve(window.webgazer)
        : reject(new Error("The eye tracker loaded but did not start."));
    script.onerror = () => {
      loading = null;
      reject(new Error("Could not load the eye tracker. Check the connection."));
    };
    document.head.appendChild(script);
  });
  return loading;
}

function cameraMessage(err) {
  const name = err && err.name;
  if (name === "NotAllowedError" || name === "SecurityError") return "Camera access was not allowed.";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No camera was found.";
  if (name === "NotReadableError") return "The camera is busy in another app.";
  return (err && err.message) || "The camera could not start.";
}

/** True where webcam gaze can work at all: a mouse-like pointer and a camera API. */
export function eyeControlSupported() {
  return (
    window.isSecureContext &&
    !!navigator.mediaDevices?.getUserMedia &&
    window.matchMedia("(pointer: fine)").matches
  );
}

export function createWebGazerSource() {
  let wg = null;
  /** The camera really started; only then is there a stream to stop. */
  let started = false;

  return {
    name: "webgazer",

    async start(onSample) {
      wg = await loadWebGazer();
      wg.params.faceMeshSolutionPath = FACE_MESH_PATH;
      // Each visitor is a new face: never reuse a stored model.
      wg.saveDataAcrossSessions(false);
      wg.clearData();
      wg.setGazeListener((data) => {
        if (data) onSample({ x: data.x, y: data.y });
      })
        .showPredictionPoints(false)
        .applyKalmanFilter(true);
      try {
        await wg.begin();
        started = true;
      } catch (err) {
        throw new Error(cameraMessage(err));
      }
    },

    recordCalibrationClick(x, y) {
      wg?.recordScreenPosition(x, y, "click");
    },

    learnFromMouse(on) {
      if (!wg) return;
      if (on) wg.addMouseEventListeners();
      else wg.removeMouseEventListeners();
    },

    forget() {
      wg?.clearData();
    },

    setPreviewVisible(visible) {
      wg?.showVideoPreview(visible);
    },

    stop() {
      if (!wg) return;
      wg.clearGazeListener();
      if (started) {
        wg.removeMouseEventListeners();
        wg.stopVideo();
        wg.end();
      }
      wg = null;
      started = false;
    },
  };
}
