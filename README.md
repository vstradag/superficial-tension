# Superficial Tension — eye gaze (static)

Interactive gaze piece: static HTML/CSS/JS, `frames-index.json`, and raster frames under `frames/out/`.

## Local preview

```bash
npm run extract && npm run build-index   # after changing manifest or source .mp4 clips
python3 -m http.server 8080
```

Open http://localhost:8080/

**Idle vs. interaction:** When the pointer is still for a short moment, the canvas shows **`CENTER.png`** (static). While you move the pointer, the app blends **JPG frames** extracted from your source clips — that motion can look “video-like” but it is **not** the old `ALIVE.mp4` loop. If you still see old behavior, hard-refresh or bump the `?v=` on the script tag in `index.html` (browsers cache ES modules aggressively). After deploying or syncing to another site, load the new `index.html` + `js/app.js`.

## Eye control (webcam)

On desktop the intro offers **Cursor** or **Your eyes · webcam**. Eyes uses
[WebGazer](https://webgazer.cs.brown.edu/) (`vendor/webgazer.js`, loaded only
when chosen) with the gaze pipeline ported from PetrifEye (`js/gaze/`):

0. **Set-up:** the camera view shows a face box; centre your face, then
   Start. That click also enters full screen (browsers only allow it from a
   click, and the camera prompt or a refusal can undo the first try).
1. **Calibration:** click each of 3×3 points five times (trains WebGazer).
2. **Validation:** look at five more points without clicking. Their median
   raw gaze fits a per-axis affine correction and gives the accuracy shown in
   the bar at the bottom (`Eyes · ±N px`).
3. **Live:** correction → median (spikes, blinks) → One Euro (jitter) →
   fixation hold (a still look stays still) → velocity lead (pays back the
   filter lag on a jump) → the same entry point the cursor uses.

A calibration holds only for the view it was made in: if the view changes
(full screen ends, the window resizes) calibration restarts, and live gaze
pauses until the view is back or you recalibrate. A Full screen button shows
whenever the page is not full screen. The bar offers Recalibrate, Show gaze,
Camera and Use cursor. Camera denied or no face: the cursor
takes over with a message. Frames never leave the browser. Embedding the
page in an iframe needs `allow="camera"`. Tests: `npm run check`.

## Deploy on Vercel (static)

1. Push this repo to GitHub (include `frames/out/` — required at runtime).
2. Vercel → **Import** the repo.
3. **Framework:** Other. **Build command:** leave empty. **Output directory:** `.` (root, where `index.html` lives).
4. Deploy and open the production URL.

If any single file exceeds GitHub’s 100 MB limit, use [Git LFS](https://git-lfs.com) for that asset or split the pipeline.

## Pipeline (developers)

- Source clips and `manifest.json` → `npm run extract` → `npm run build-index` → updates `frames/out/` and `frames-index.json`.
