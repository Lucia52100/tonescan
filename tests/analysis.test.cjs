const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const { pathToFileURL } = require("node:url");
const path = require("node:path");

let m;
before(async () => {
  m = await import(pathToFileURL(path.join(__dirname, "..", "src", "analysis.js")).href);
});

function rgba(pixels) {
  const out = new Uint8ClampedArray(pixels.length * 4);
  pixels.forEach((p, i) => out.set(p, i * 4));
  return out;
}

test("Rec.709 encoded luma hits known black, white and primary values", () => {
  assert.equal(m.luma(0, 0, 0), 0);
  assert.ok(Math.abs(m.luma(255, 255, 255) - 255) < 1e-10);
  assert.ok(Math.abs(m.luma(255, 0, 0) - 54.213) < 1e-10);
  assert.ok(Math.abs(m.luma(0, 255, 0) - 182.376) < 1e-10);
  assert.ok(Math.abs(m.luma(0, 0, 255) - 18.411) < 1e-10);
  assert.equal(m.luminanceIndex(255, 0, 0), 54);
});

test("uniform midtone statistics and histogram totals are exact", () => {
  const data = rgba(Array.from({ length: 9 }, () => [70, 140, 210, 255]));
  const s = m.analyzePixels(data, 3, 3);
  assert.equal(s.visible, 9);
  assert.equal(s.ignoredTransparent, 0);
  assert.equal(s.mean.r, 70);
  assert.equal(s.mean.g, 140);
  assert.equal(s.mean.b, 210);
  assert.equal(s.histogram.r[70], 9);
  assert.equal(s.histogram.g[140], 9);
  assert.equal(s.histogram.b[210], 9);
  const y = m.luminanceIndex(70, 140, 210);
  assert.equal(s.histogram.luma.reduce((a, b) => a + b, 0), 9);
  assert.equal(s.histogram.luma[y], 9);
  assert.equal(s.tonal.midtones, 100);
  assert.equal(s.clipping.anyHighlightsPct, 0);
  assert.equal(s.clipping.anyShadowsPct, 0);
  assert.equal(s.contrastRange, 0);
  assert.equal(s.contrastClass, "偏平");
});

test("channel clipping and tonal percentages count pixels, not channels", () => {
  const s = m.analyzePixels(rgba([
    [0, 0, 0, 255],
    [255, 255, 255, 255],
    [255, 0, 0, 255],
    [128, 128, 128, 255],
  ]), 2, 2);
  assert.equal(s.visible, 4);
  assert.equal(s.clipping.anyHighlights, 2);
  assert.equal(s.clipping.allWhitePct, 25);
  assert.equal(s.clipping.anyShadows, 2);
  assert.equal(s.clipping.allBlackPct, 25);
  assert.equal(s.clipping.high.r, 50);
  assert.equal(s.clipping.high.g, 25);
  assert.equal(s.clipping.low.g, 50);
  assert.equal(s.tonal.shadows, 50);
  assert.equal(s.tonal.midtones, 25);
  assert.equal(s.tonal.highlights, 25);
  assert.ok(Math.abs(s.tonal.shadows + s.tonal.midtones + s.tonal.highlights - 100) < 1e-10);
  assert.deepEqual(s.percentiles, { p1: 0, p5: 0, p50: 54, p95: 255, p99: 255 });
  assert.equal(s.contrastRange, 255);
  assert.equal(s.contrastClass, "较高");
});

test("histogram percentiles follow nearest-rank order statistics", () => {
  const hist = new Array(256).fill(0);
  for (const value of [0, 64, 128, 192, 255]) hist[value] = 1;
  assert.equal(m.percentileFromHistogram(hist, 5, 0), 0);
  assert.equal(m.percentileFromHistogram(hist, 5, 50), 128);
  assert.equal(m.percentileFromHistogram(hist, 5, 100), 255);
  assert.equal(m.percentileFromHistogram(hist, 5, 20), 0);
  assert.equal(m.percentileFromHistogram(hist, 5, 21), 64);
  assert.equal(m.percentileFromHistogram(hist, 5, 99), 255);
  assert.throws(() => m.percentileFromHistogram(hist, 5, -1), RangeError);
  assert.throws(() => m.percentileFromHistogram(hist, 0, 50), RangeError);
});

test("alpha threshold excludes invisible pixels; all-transparent input fails clearly", () => {
  const data = rgba([[0, 0, 0, 0], [255, 255, 255, 15], [100, 100, 100, 16], [200, 200, 200, 255]]);
  const s = m.analyzePixels(data, 2, 2);
  assert.equal(s.visible, 2);
  assert.equal(s.ignoredTransparent, 2);
  assert.equal(s.mean.r, 150);
  assert.throws(() => m.analyzePixels(rgba([[9, 10, 11, 0]]), 1, 1), (e) => e instanceof m.NoVisiblePixelsError && e.code === "NO_VISIBLE_PIXELS");
  assert.throws(() => m.analyzePixels(new Uint8ClampedArray(3), 1, 1), RangeError);
  assert.throws(() => m.analyzePixels(data, 0, 2), RangeError);
});

test("sampleAt reads the center pixel and a clipped 5x5 neighborhood average", () => {
  const pixels = [];
  for (let y = 0; y < 3; y += 1) for (let x = 0; x < 3; x += 1) pixels.push([x * 10 + y + 1, x + y * 3 + 2, 50 + x + y, 255]);
  const sample = m.sampleAt(rgba(pixels), 3, 3, 1, 1, 2);
  assert.equal(sample.x, 1);
  assert.equal(sample.y, 1);
  assert.deepEqual([sample.r, sample.g, sample.b], [12, 6, 52]);
  assert.equal(sample.neighborhood.count, 9);
  assert.equal(sample.hex, "#0C0634");
  assert.ok(Math.abs(sample.luma - m.luma(12, 6, 52)) < 1e-10);
  assert.throws(() => m.sampleAt(rgba(pixels), 3, 3, 3, 1), RangeError);
});

test("formatting, hex and contrast helper handle edge values honestly", () => {
  assert.equal(m.formatPercent(0), "0.0%");
  assert.equal(m.formatPercent(0.04), "<0.1%");
  assert.equal(m.formatPercent(0.05), "0.1%");
  assert.equal(m.formatPercent(99.96), "100.0%");
  assert.equal(m.formatDeltaPercent(null), "—");
  assert.equal(m.formatDeltaPercent(0.04), "0.0%");
  assert.equal(m.formatDeltaPercent(3.21), "+3.2%");
  assert.equal(m.formatDeltaPercent(-1.25), "-1.3%");
  assert.equal(m.toHex(-4, 300, 15.4), "#00FF0F");
  assert.equal(m.classifyContrast(59).label, "偏平");
  assert.equal(m.classifyContrast(60).label, "适中");
  assert.equal(m.classifyContrast(150).label, "较高");
});

test("findings flag clipped highlights and shadows without declaring taste", () => {
  const white = m.analyzePixels(rgba([[255, 255, 255, 255], [255, 240, 240, 255]]), 2, 1);
  const whiteFinding = m.buildFindings(white).find((f) => f.title.includes("高光"));
  assert.equal(whiteFinding.level, "warn");
  const black = m.analyzePixels(rgba(Array.from({ length: 80 }, () => [0, 0, 0, 255])), 8, 10);
  assert.equal(m.buildFindings(black).find((f) => f.title.includes("暗部")).level, "warn");
  const flat = m.analyzePixels(rgba([[128, 128, 128, 255], [128, 128, 128, 255]]), 2, 1);
  const texts = m.buildFindings(flat).map((f) => f.detail).join(" ");
  assert.match(texts, /不是好坏评分/);
  assert.match(m.composeSummary(white), /高光占/);
});
