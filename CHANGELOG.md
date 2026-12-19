# Changelog

## 1.0.0 — 2026-12-19

- First public release: local-only 8-bit tone inspection lightbox.
- RGB + encoded-luma 256-bin histogram with square-root vertical scaling.
- Nearest-rank luminance percentiles, P5–P95 contrast span and three tonal zones.
- Per-channel and all-channel highlight/shadow clipping counts.
- Click-to-sample pixel RGB/HEX/encoded luma with a 5×5 neighbourhood mean.
- Drag/drop, paste, file picker; local decode, reset and safe decode errors.
- Strict CSP, no network/storage APIs, installable PWA and minimal offline shell.
- Pure analysis module with Node built-in tests; Chrome end-to-end and live GitHub Pages checks.
