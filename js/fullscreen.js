/**
 * Full screen, best effort. Browsers grant it only from a click and may still
 * refuse (Chrome: "not granted"), so callers must cope with either outcome.
 */

export const isFullscreen = () => !!(document.fullscreenElement || document.webkitFullscreenElement);

export const fullscreenAvailable = () => !!(document.fullscreenEnabled || document.webkitFullscreenEnabled);

/**
 * Call from a click handler (or straight after one).
 * @returns {Promise<boolean>} whether the page is now full screen.
 */
export function requestFullscreenBestEffort() {
  if (isFullscreen()) return Promise.resolve(true);
  const el = document.documentElement;
  const req = el.requestFullscreen || el.webkitRequestFullscreen || el.msRequestFullscreen;
  if (!req) return Promise.resolve(false);
  try {
    const p = req.call(el);
    return p && typeof p.then === "function"
      ? p.then(isFullscreen, () => false)
      : Promise.resolve(isFullscreen());
  } catch {
    return Promise.resolve(false);
  }
}

/**
 * Small "Full screen" button, shown whenever the page is not full screen, so a
 * refused or ended full screen can always be re-entered with a fresh click.
 * @returns {() => void} cleanup
 */
export function mountFullscreenButton(root) {
  if (!fullscreenAvailable()) return () => {};
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "eye-gaze-fs";
  btn.textContent = "Full screen";
  const sync = () => {
    btn.hidden = isFullscreen();
  };
  const onClick = () => {
    requestFullscreenBestEffort();
  };
  btn.addEventListener("click", onClick);
  document.addEventListener("fullscreenchange", sync);
  document.addEventListener("webkitfullscreenchange", sync);
  sync();
  root.appendChild(btn);
  return () => {
    btn.removeEventListener("click", onClick);
    document.removeEventListener("fullscreenchange", sync);
    document.removeEventListener("webkitfullscreenchange", sync);
    btn.remove();
  };
}
