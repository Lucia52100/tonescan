# Changelog

## 1.1.0 — 2026-12-19

- Reworked ToneScope as a darkroom analysis console with deep ink-blue work surfaces and cyan, magenta, blue and amber used only for data, waveform and status signals.
- Opening the app now exposes file input and analysis readout immediately. The desktop layout pairs the source tray and readout screen; the mobile layout builds a vertical sampling and reading sequence.
- Added a “工具介绍” modal dialog for purpose, metric explanations and limits. It supports close buttons, backdrop click, Escape, focus containment and focus return.
- Rewrote interface, guide and README copy in a direct product voice; preserved image analysis formulas, validation, local-only decoding, sampling and PWA behaviour.
- Updated screenshots, PWA metadata and the versioned offline cache to 1.1.0.

## 1.0.0 — 2026-12-19

- First public release: local-only 8-bit tone inspection lightbox.
- RGB + encoded-luma 256-bin histogram with square-root vertical scaling.
- Nearest-rank luminance percentiles, P5–P95 contrast span and three tonal zones.
- Per-channel and all-channel highlight/shadow clipping counts.
- Click-to-sample pixel RGB/HEX/encoded luma with a 5×5 neighbourhood mean.
- Drag/drop, paste, file picker; local decode, reset and safe decode errors.
- Strict CSP, no network/storage APIs, installable PWA and minimal offline shell.
- Pure analysis module with Node built-in tests; Chrome end-to-end and live GitHub Pages checks.
