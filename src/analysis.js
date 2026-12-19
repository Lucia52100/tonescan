/**
 * Pure, local-only analysis of 8-bit sRGB pixels.
 * No DOM, no network, no storage.
 */

export const LUMA_R = 0.2126;
export const LUMA_G = 0.7152;
export const LUMA_B = 0.0722;
export const ANALYSIS_MAX_EDGE = 960;
export const ALPHA_VISIBLE_MIN = 16;
export const TONAL_SPLIT = Object.freeze({ shadow: 64, highlight: 192 });

export class NoVisiblePixelsError extends Error {
  constructor() {
    super("这张图片没有可分析的不透明像素。");
    this.name = "NoVisiblePixelsError";
    this.code = "NO_VISIBLE_PIXELS";
  }
}

export function clampChannel(value) {
  return Math.max(0, Math.min(255, Math.round(Number(value) || 0)));
}

/** Encoded (display-referred) Rec.709 luma in the 0–255 domain. */
export function luma(r, g, b) {
  return LUMA_R * r + LUMA_G * g + LUMA_B * b;
}

export function luminanceIndex(r, g, b) {
  return clampChannel(luma(r, g, b));
}

export function toHex(r, g, b) {
  return "#" + [r, g, b].map((v) => clampChannel(v).toString(16).padStart(2, "0")).join("").toUpperCase();
}

export function percentileFromHistogram(hist, total, percentile) {
  if (!Number.isFinite(percentile) || percentile < 0 || percentile > 100) {
    throw new RangeError("percentile must be between 0 and 100");
  }
  if (!Number.isInteger(total) || total <= 0) throw new RangeError("total must be a positive integer");
  const target = Math.min(total - 1, Math.max(0, Math.ceil((percentile / 100) * total) - 1));
  let seen = 0;
  for (let i = 0; i < hist.length; i += 1) {
    seen += hist[i];
    if (seen > target) return i;
  }
  return hist.length - 1;
}

export function classifyContrast(range) {
  if (range < 60) return { label: "偏平", level: "note" };
  if (range < 150) return { label: "适中", level: "ok" };
  return { label: "较高", level: "note" };
}

export function analyzePixels(data, width, height, { alphaThreshold = ALPHA_VISIBLE_MIN } = {}) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new RangeError("width and height must be positive integers");
  }
  if (!data || data.length < width * height * 4) throw new RangeError("RGBA data is shorter than width × height × 4");
  if (!Number.isInteger(alphaThreshold) || alphaThreshold < 0 || alphaThreshold > 255) {
    throw new RangeError("alphaThreshold must be an integer between 0 and 255");
  }

  const histR = new Array(256).fill(0);
  const histG = new Array(256).fill(0);
  const histB = new Array(256).fill(0);
  const histL = new Array(256).fill(0);
  let visible = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumL = 0;
  let allZero = 0;
  let allMax = 0;
  let anyZero = 0;
  let anyMax = 0;
  let redZero = 0;
  let greenZero = 0;
  let blueZero = 0;
  let redMax = 0;
  let greenMax = 0;
  let blueMax = 0;
  let shadows = 0;
  let midtones = 0;
  let highlights = 0;

  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < alphaThreshold) continue;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const y = luminanceIndex(r, g, b);
    visible += 1;
    sumR += r;
    sumG += g;
    sumB += b;
    sumL += luma(r, g, b);
    histR[r] += 1;
    histG[g] += 1;
    histB[b] += 1;
    histL[y] += 1;
    if (r === 0) redZero += 1;
    if (g === 0) greenZero += 1;
    if (b === 0) blueZero += 1;
    if (r === 255) redMax += 1;
    if (g === 255) greenMax += 1;
    if (b === 255) blueMax += 1;
    if (r === 0 && g === 0 && b === 0) allZero += 1;
    if (r === 255 && g === 255 && b === 255) allMax += 1;
    if (r === 0 || g === 0 || b === 0) anyZero += 1;
    if (r === 255 || g === 255 || b === 255) anyMax += 1;
    if (y < TONAL_SPLIT.shadow) shadows += 1;
    else if (y < TONAL_SPLIT.highlight) midtones += 1;
    else highlights += 1;
  }

  if (visible === 0) throw new NoVisiblePixelsError();

  const pct = (count) => (count / visible) * 100;
  const meanR = sumR / visible;
  const meanG = sumG / visible;
  const meanB = sumB / visible;
  const p1 = percentileFromHistogram(histL, visible, 1);
  const p5 = percentileFromHistogram(histL, visible, 5);
  const p50 = percentileFromHistogram(histL, visible, 50);
  const p95 = percentileFromHistogram(histL, visible, 95);
  const p99 = percentileFromHistogram(histL, visible, 99);
  const contrastRange = p95 - p5;
  const contrast = classifyContrast(contrastRange);

  return {
    width,
    height,
    visible,
    ignoredTransparent: width * height - visible,
    mean: { r: meanR, g: meanG, b: meanB, luma: sumL / visible },
    histogram: { r: histR, g: histG, b: histB, luma: histL },
    percentiles: { p1, p5, p50, p95, p99 },
    contrastRange,
    contrastClass: contrast.label,
    tonal: {
      shadows: pct(shadows),
      midtones: pct(midtones),
      highlights: pct(highlights),
    },
    clipping: {
      anyHighlights: anyMax,
      anyShadows: anyZero,
      anyHighlightsPct: pct(anyMax),
      anyShadowsPct: pct(anyZero),
      allWhitePct: pct(allMax),
      allBlackPct: pct(allZero),
      high: { r: pct(redMax), g: pct(greenMax), b: pct(blueMax) },
      low: { r: pct(redZero), g: pct(greenZero), b: pct(blueZero) },
    },
    balances: {
      redVsGreenPct: meanG > 0 ? ((meanR - meanG) / meanG) * 100 : null,
      blueVsGreenPct: meanG > 0 ? ((meanB - meanG) / meanG) * 100 : null,
    },
  };
}

export function sampleAt(data, width, height, x, y, radius = 2) {
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= width || y >= height) {
    throw new RangeError("sample point is outside the image");
  }
  const cx = Math.floor(x);
  const cy = Math.floor(y);
  const ci = (cy * width + cx) * 4;
  const center = { r: data[ci], g: data[ci + 1], b: data[ci + 2], a: data[ci + 3] };
  let sr = 0;
  let sg = 0;
  let sb = 0;
  let n = 0;
  const r = Math.max(0, Math.floor(radius));
  for (let yy = Math.max(0, cy - r); yy <= Math.min(height - 1, cy + r); yy += 1) {
    for (let xx = Math.max(0, cx - r); xx <= Math.min(width - 1, cx + r); xx += 1) {
      const i = (yy * width + xx) * 4;
      sr += data[i];
      sg += data[i + 1];
      sb += data[i + 2];
      n += 1;
    }
  }
  return {
    x: cx,
    y: cy,
    ...center,
    luma: luma(center.r, center.g, center.b),
    hex: toHex(center.r, center.g, center.b),
    neighborhood: { r: sr / n, g: sg / n, b: sb / n, count: n },
  };
}

export function formatPercent(value) {
  if (!Number.isFinite(value)) return "—";
  if (value > 0 && value < 0.05) return "<0.1%";
  return `${value.toFixed(1)}%`;
}

export function formatDeltaPercent(value) {
  if (value === null || !Number.isFinite(value)) return "—";
  const rounded = Math.abs(value) < 0.05 ? 0 : value;
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(1)}%`;
}

export function buildFindings(stats) {
  const out = [];
  const { clipping, contrastRange, contrastClass, tonal } = stats;
  if (clipping.anyHighlightsPct >= 0.05) {
    out.push({
      level: clipping.anyHighlightsPct >= 1 ? "warn" : "note",
      title: "高光有通道到顶",
      detail: `${formatPercent(clipping.anyHighlightsPct)} 的像素至少一个颜色通道为 255（R ${formatPercent(clipping.high.r)} / G ${formatPercent(clipping.high.g)} / B ${formatPercent(clipping.high.b)}）。到顶的细节无法靠后期找回，先看高光区域与彩色高光。`,
    });
  } else {
    out.push({ level: "ok", title: "高光通道未明显撞顶", detail: "几乎或没有像素触及 255；仍请在 100% 视图检查重要高光细节。" });
  }
  if (clipping.anyShadowsPct >= 0.05) {
    out.push({
      level: clipping.anyShadowsPct >= 1 ? "warn" : "note",
      title: "暗部有通道并底",
      detail: `${formatPercent(clipping.anyShadowsPct)} 的像素至少一个颜色通道为 0（R ${formatPercent(clipping.low.r)} / G ${formatPercent(clipping.low.g)} / B ${formatPercent(clipping.low.b)}）。检查是纯黑剪裁，还是饱和色块里的单通道归零。`,
    });
  } else {
    out.push({ level: "ok", title: "暗部通道未明显并底", detail: "几乎或没有像素触及 0；若画面本来就很暗，仍要留意噪点与层次。" });
  }
  if (contrastRange < 60) {
    out.push({ level: "note", title: "影调跨度偏平", detail: `P5–P95 的编码亮度只差 ${contrastRange} 级，画面可能较灰、较柔。先确认这是否是拍摄意图，再决定要不要加反差；这是描述性读数，不是好坏评分。` });
  } else if (contrastRange >= 150) {
    out.push({ level: "note", title: "影调跨度较高", detail: `P5–P95 的编码亮度相差 ${contrastRange} 级。暗部或高光可能比较紧，调整白场、黑场时多观察两端。` });
  } else {
    out.push({ level: "ok", title: `影调反差${contrastClass}`, detail: `P5–P95 的编码亮度跨度 ${contrastRange} 级；这是一个描述性读数，不是好坏评分。` });
  }
  if (tonal.highlights < 1 && tonal.shadows < 1) {
    out.push({ level: "note", title: "两端影调很少", detail: "高光与暗部各不足 1%，大部分像素都在中间调；画面可能有意低反差或曝光较集中。" });
  }
  return out;
}

export function composeSummary(stats) {
  const t = stats.tonal;
  const dominant = t.midtones >= t.shadows && t.midtones >= t.highlights
    ? "中间调"
    : t.shadows >= t.highlights ? "暗部" : "高光";
  const clip = stats.clipping.anyHighlightsPct >= 0.05
    ? `单通道高光撞顶 ${formatPercent(stats.clipping.anyHighlightsPct)}`
    : stats.clipping.anyShadowsPct >= 0.05
      ? `单通道暗部并底 ${formatPercent(stats.clipping.anyShadowsPct)}`
      : "两端通道未见明显剪裁";
  return `${dominant}占 ${formatPercent(Math.max(t.midtones, t.shadows, t.highlights))}，${clip}，P5–P95 跨度 ${stats.contrastRange} 级。`;
}
