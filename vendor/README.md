# Vendored dependencies

## webgazer.js — Brown copy (Last-Modified 2026-02-24)

[WebGazer.js](https://webgazer.cs.brown.edu/), webcam eye tracking, by the
Brown HCI group. Licensed GPLv3 (LGPLv3 for companies valued under $1M); it
keeps its own licence and is only loaded when a visitor chooses "your eyes".
Copied from PetrifEye's `vendor/`, which took it from
`https://webgazer.cs.brown.edu/webgazer.js`.

It downloads its MediaPipe face-mesh model at runtime from
`https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh@0.4.1633559619/`
(Apache-2.0), set in `js/gaze/webgazer-source.js`. That version MUST match
the face_mesh code bundled inside webgazer.js. Check with:

    grep -oE "16[0-9]{8}" vendor/webgazer.js

and update `FACE_MESH_VERSION` if you replace webgazer.js.

Camera frames never leave the browser: WebGazer runs entirely on the page.
