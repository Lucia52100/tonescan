import {
  ALPHA_VISIBLE_MIN,
  ANALYSIS_MAX_EDGE,
  NoVisiblePixelsError,
  analyzePixels,
  buildFindings,
  composeSummary,
  formatDeltaPercent,
  formatPercent,
  sampleAt,
} from "./analysis.js";

const $ = (id) => document.getElementById(id);
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const IMAGE_NAME = /\.(jpe?g|png|webp|avif|gif|bmp|heic|heif)$/i;
const DROP_LABEL = "载入照片：点击选择，或把图片拖到这里";

const state = {
  sourceUrl: null,
  work: document.createElement("canvas"),
  workContext: null,
  previewContext: null,
  pixels: null,
  stats: null,
  sample: null,
  loadToken: 0,
};
state.workContext = state.work.getContext("2d", { willReadFrequently: true });
state.previewContext = $("preview-canvas").getContext("2d");

let toastTimer = 0;

function showToast(message, isError = false) {
  window.clearTimeout(toastTimer);
  const toast = $("toast");
  toast.textContent = message;
  toast.classList.toggle("is-error", isError);
  toast.hidden = false;
  toastTimer = window.setTimeout(() => { toast.hidden = true; }, 3400);
}

function hideToast() {
  window.clearTimeout(toastTimer);
  const toast = $("toast");
  toast.textContent = "";
  toast.classList.remove("is-error");
  toast.hidden = true;
}

function announce(message) {
  $("live-status").textContent = "";
  window.setTimeout(() => { $("live-status").textContent = message; }, 20);
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function formatCount(value) {
  return new Intl.NumberFormat("zh-CN").format(value);
}

function drawPreview(sample = null) {
  const canvas = $("preview-canvas");
  const ctx = state.previewContext;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(state.work, 0, 0);
  if (!sample) return;
  const w = canvas.width;
  const h = canvas.height;
  const scale = Math.max(0.7, Math.min(w, h) / 420);
  ctx.save();
  ctx.lineWidth = Math.max(1.5, 3.5 * scale);
  for (const color of ["rgba(2,8,12,.82)", "#77efe3"]) {
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.moveTo(sample.x + 0.5, 0);
    ctx.lineTo(sample.x + 0.5, h);
    ctx.moveTo(0, sample.y + 0.5);
    ctx.lineTo(w, sample.y + 0.5);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(sample.x + 0.5, sample.y + 0.5, 11 * scale, 0, Math.PI * 2);
    ctx.stroke();
    ctx.lineWidth = Math.max(1, 2 * scale);
  }
  ctx.restore();
}

function drawHistogram(stats) {
  const canvas = $("hist-canvas");
  const ctx = canvas.getContext("2d");
  const W = canvas.width;
  const H = canvas.height;
  const left = 14;
  const right = W - 14;
  const top = 13;
  const base = H - 19;
  const plotH = base - top;
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = "#050e14";
  ctx.fillRect(0, 0, W, H);

  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i += 1) {
    const x = left + ((right - left) * i) / 4;
    ctx.strokeStyle = i === 0 || i === 4 ? "rgba(133,181,195,.24)" : "rgba(133,181,195,.085)";
    ctx.beginPath();
    ctx.moveTo(x + 0.5, top);
    ctx.lineTo(x + 0.5, base);
    ctx.stroke();
  }
  for (let i = 1; i <= 3; i += 1) {
    const y = base - (plotH * i) / 4;
    ctx.strokeStyle = "rgba(133,181,195,.065)";
    ctx.beginPath();
    ctx.moveTo(left, y + 0.5);
    ctx.lineTo(right, y + 0.5);
    ctx.stroke();
  }

  let maxCount = 1;
  for (const name of ["r", "g", "b", "luma"]) {
    for (const value of stats.histogram[name]) if (value > maxCount) maxCount = value;
  }
  const xFor = (i) => left + ((right - left) * i) / 255;
  const yFor = (count) => base - Math.sqrt(count / maxCount) * plotH;

  for (const [name, fill] of [
    ["r", "rgba(255,107,157,.43)"],
    ["g", "rgba(85,220,212,.38)"],
    ["b", "rgba(126,168,255,.48)"],
  ]) {
    const hist = stats.histogram[name];
    ctx.beginPath();
    ctx.moveTo(xFor(0), base);
    for (let i = 0; i < 256; i += 1) ctx.lineTo(xFor(i), yFor(hist[i]));
    ctx.lineTo(xFor(255), base);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.globalCompositeOperation = "lighter";
    ctx.fill();
  }
  ctx.globalCompositeOperation = "source-over";

  ctx.beginPath();
  for (let i = 0; i < 256; i += 1) {
    const x = xFor(i);
    const y = yFor(stats.histogram.luma[i]);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = "rgba(239,244,217,.92)";
  ctx.lineWidth = 2;
  ctx.lineJoin = "round";
  ctx.stroke();

  const gradient = ctx.createLinearGradient(left, 0, right, 0);
  gradient.addColorStop(0, "#03080c");
  gradient.addColorStop(0.25, "#23343f");
  gradient.addColorStop(0.5, "#607982");
  gradient.addColorStop(0.75, "#b1c7cc");
  gradient.addColorStop(1, "#eff4ec");
  ctx.fillStyle = gradient;
  ctx.fillRect(left, H - 11, right - left, 5);
  ctx.strokeStyle = "rgba(141,202,213,.25)";
  ctx.strokeRect(left + 0.5, H - 11.5, right - left - 1, 6);
  canvas.setAttribute("aria-label", `RGB 叠加直方图。中位编码亮度 ${stats.percentiles.p50}，P5 为 ${stats.percentiles.p5}，P95 为 ${stats.percentiles.p95}。红、绿、蓝通道均值分别为 ${stats.mean.r.toFixed(1)}、${stats.mean.g.toFixed(1)}、${stats.mean.b.toFixed(1)}。`);
}

function renderReport(stats, original) {
  $("summary-text").textContent = composeSummary(stats);
  $("stat-p50").textContent = String(stats.percentiles.p50);
  $("stat-mean").textContent = stats.mean.luma.toFixed(1);
  $("stat-range").textContent = `${stats.contrastRange} 级`;
  $("stat-class").textContent = stats.contrastClass;

  $("bar-shadows").value = stats.tonal.shadows;
  $("bar-mids").value = stats.tonal.midtones;
  $("bar-highlights").value = stats.tonal.highlights;
  $("tone-shadows").textContent = formatPercent(stats.tonal.shadows);
  $("tone-mids").textContent = formatPercent(stats.tonal.midtones);
  $("tone-highlights").textContent = formatPercent(stats.tonal.highlights);

  $("clip-highlights").textContent = formatPercent(stats.clipping.anyHighlightsPct);
  $("clip-white").textContent = formatPercent(stats.clipping.allWhitePct);
  $("clip-shadows").textContent = formatPercent(stats.clipping.anyShadowsPct);
  $("clip-black").textContent = formatPercent(stats.clipping.allBlackPct);

  $("channel-r").textContent = stats.mean.r.toFixed(1);
  $("channel-g").textContent = stats.mean.g.toFixed(1);
  $("channel-b").textContent = stats.mean.b.toFixed(1);
  $("delta-r").textContent = formatDeltaPercent(stats.balances.redVsGreenPct);
  $("delta-b").textContent = formatDeltaPercent(stats.balances.blueVsGreenPct);

  const list = $("findings");
  list.replaceChildren();
  for (const finding of buildFindings(stats)) {
    const item = document.createElement("li");
    item.className = finding.level;
    const title = document.createElement("strong");
    title.textContent = finding.title;
    const detail = document.createElement("span");
    detail.textContent = finding.detail;
    item.append(title, detail);
    list.append(item);
  }

  drawHistogram(stats);
  const omitted = stats.ignoredTransparent
    ? `透明像素 ${formatCount(stats.ignoredTransparent)} 个不参与统计。`
    : "全部采样像素均参与统计。";
  $("analysis-note").textContent = `分析采样 ${stats.width} × ${stats.height}（${formatCount(stats.visible)} 个不透明像素），原图 ${original.width} × ${original.height}；长边缩至最多 ${ANALYSIS_MAX_EDGE} px，alpha < ${ALPHA_VISIBLE_MIN} 视为透明。${omitted}`;
}

function resetView() {
  state.pixels = null;
  state.stats = null;
  state.sample = null;
  state.work.width = 1;
  state.work.height = 1;

  const preview = $("preview-canvas");
  preview.width = 1;
  preview.height = 1;
  preview.removeAttribute("aria-label");
  state.previewContext.clearRect(0, 0, 1, 1);
  $("preview-shell").hidden = true;
  $("empty-state").hidden = false;
  $("clear-button").hidden = true;
  $("sample-card").hidden = true;
  $("results").hidden = true;
  $("results-empty").hidden = false;

  $("drop-zone").classList.remove("has-image", "is-dragging");
  $("drop-zone").setAttribute("role", "button");
  $("drop-zone").tabIndex = 0;
  $("drop-zone").setAttribute("aria-label", DROP_LABEL);

  const status = $("status-pill");
  status.textContent = "等待照片";
  status.classList.remove("is-loaded");
  $("file-line").textContent = "当前未载入照片。";

  $("summary-text").textContent = "";
  for (const id of ["stat-p50", "stat-mean", "stat-range", "stat-class", "tone-shadows", "tone-mids", "tone-highlights", "clip-highlights", "clip-white", "clip-shadows", "clip-black", "channel-r", "channel-g", "channel-b", "delta-r", "delta-b"]) {
    $(id).textContent = "";
  }
  for (const id of ["bar-shadows", "bar-mids", "bar-highlights"]) $(id).value = 0;
  $("findings").replaceChildren();
  $("analysis-note").textContent = "";

  const hist = $("hist-canvas");
  hist.getContext("2d").clearRect(0, 0, hist.width, hist.height);
  hist.removeAttribute("aria-label");

  const swatch = $("sample-swatch");
  swatch.getContext("2d").clearRect(0, 0, swatch.width, swatch.height);
  $("sample-xy").textContent = "X — / Y —";
  $("sample-hex").textContent = "—";
  $("sample-rgb").textContent = "—";
  $("sample-note").textContent = "";
}

function clearImage({ tell = true } = {}) {
  state.loadToken += 1;
  if (state.sourceUrl) URL.revokeObjectURL(state.sourceUrl);
  state.sourceUrl = null;
  $("file-input").value = "";
  resetView();
  if (tell) {
    showToast("照片已移除，预览、取样与读数已清空。");
    announce("照片、取样预览与读数已清空。");
  }
}

function swallowOldUrl(url) {
  if (url) URL.revokeObjectURL(url);
}

async function loadFile(file) {
  if (!file) return;
  hideToast();
  const looksImage = (file.type && file.type.startsWith("image/")) || IMAGE_NAME.test(file.name || "");
  if (!looksImage) {
    $("file-input").value = "";
    showToast("这个文件不是图像格式。请选择 JPEG、PNG、WebP 或 AVIF 等照片。", true);
    announce("载入失败：文件类型不是图像。");
    return;
  }
  if (file.size > MAX_FILE_BYTES) {
    $("file-input").value = "";
    showToast("这张图片超过 50 MB。请先缩小尺寸或导出为更轻的副本再载入。", true);
    announce("载入失败：图片超过 50 MB。");
    return;
  }

  const ticket = ++state.loadToken;
  const url = URL.createObjectURL(file);
  const image = new Image();
  image.decoding = "async";
  try {
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error("IMAGE_DECODE_FAILED"));
      image.src = url;
    });
    if (image.decode) await image.decode().catch(() => {});
    if (ticket !== state.loadToken) {
      swallowOldUrl(url);
      return;
    }
    const original = { width: image.naturalWidth || image.width, height: image.naturalHeight || image.height };
    if (!original.width || !original.height) throw new Error("IMAGE_EMPTY");
    const scale = Math.min(1, ANALYSIS_MAX_EDGE / Math.max(original.width, original.height));
    const width = Math.max(1, Math.round(original.width * scale));
    const height = Math.max(1, Math.round(original.height * scale));
    state.work.width = width;
    state.work.height = height;
    const wc = state.workContext;
    wc.clearRect(0, 0, width, height);
    wc.imageSmoothingEnabled = true;
    wc.imageSmoothingQuality = "high";
    wc.drawImage(image, 0, 0, width, height);
    const pixels = wc.getImageData(0, 0, width, height).data;
    const stats = analyzePixels(pixels, width, height);

    const oldUrl = state.sourceUrl;
    state.sourceUrl = url;
    state.pixels = pixels;
    state.stats = stats;
    state.sample = null;
    swallowOldUrl(oldUrl);

    const preview = $("preview-canvas");
    preview.width = width;
    preview.height = height;
    preview.tabIndex = 0;
    drawPreview();
    preview.setAttribute("aria-label", `分析预览：${file.name}，${width} × ${height} 分析像素。点击或按 Enter 可取样一个像素。`);
    $("empty-state").hidden = true;
    $("preview-shell").hidden = false;
    $("clear-button").hidden = false;
    $("sample-card").hidden = true;
    $("results").hidden = false;
    $("results-empty").hidden = true;

    const dropZone = $("drop-zone");
    dropZone.classList.add("has-image");
    dropZone.classList.remove("is-dragging");
    dropZone.setAttribute("role", "group");
    dropZone.setAttribute("aria-label", "分析预览。点击照片读取该像素的颜色与编码亮度；更换照片请使用选择照片按钮。");
    dropZone.tabIndex = -1;

    const status = $("status-pill");
    status.textContent = "已读取 / 本地";
    status.classList.add("is-loaded");
    $("file-line").textContent = `${file.name} · ${formatBytes(file.size)} · 原图 ${original.width} × ${original.height}`;
    $("live-status").textContent = "";
    renderReport(stats, original);
    announce(`已读取 ${file.name}。${composeSummary(stats)} 点击照片可取样局部像素。`);
  } catch (error) {
    swallowOldUrl(url);
    if (ticket !== state.loadToken) return;
    const noPixels = error instanceof NoVisiblePixelsError || error.code === "NO_VISIBLE_PIXELS";
    const message = noPixels
      ? "这张图片没有可分析的不透明像素，可能整张透明。请换一张有画面内容的照片。"
      : "浏览器无法解码这张图片。请换用 JPEG、PNG、WebP 或 AVIF，或重新导出后再试。";
    showToast(message, true);
    announce(`载入失败：${message}`);
  } finally {
    $("file-input").value = "";
  }
}

function pickSample(event) {
  if (!state.pixels || !state.stats) return;
  const canvas = $("preview-canvas");
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const x = Math.max(0, Math.min(canvas.width - 1, Math.floor(((event.clientX - rect.left) / rect.width) * canvas.width)));
  const y = Math.max(0, Math.min(canvas.height - 1, Math.floor(((event.clientY - rect.top) / rect.height) * canvas.height)));
  const sample = sampleAt(state.pixels, canvas.width, canvas.height, x, y, 2);
  state.sample = sample;
  drawPreview(sample);
  const sw = $("sample-swatch").getContext("2d");
  sw.fillStyle = sample.hex;
  sw.fillRect(0, 0, 52, 52);
  $("sample-xy").textContent = `X ${x} / Y ${y} · 分析图坐标`;
  $("sample-hex").textContent = sample.hex;
  $("sample-rgb").textContent = `RGB ${sample.r}, ${sample.g}, ${sample.b} · 编码亮度 ${sample.luma.toFixed(1)}`;
  const n = sample.neighborhood;
  $("sample-note").textContent = `周围 5 × 5 平均 RGB ${Math.round(n.r)}, ${Math.round(n.g)}, ${Math.round(n.b)}。十字线只画在预览上，不写入照片。`;
  $("sample-card").hidden = false;
  announce(`取样点 X ${x}，Y ${y}，${sample.hex}，编码亮度 ${sample.luma.toFixed(1)}。`);
}

/* Tool introduction: native modal, explicit focus return and keyboard containment. */
const introDialog = $("tool-intro");
const introButton = $("intro-button");
const introClose = $("intro-close");
let introReturnFocus = null;
const INTRO_FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusableInIntro() {
  return [...introDialog.querySelectorAll(INTRO_FOCUSABLE)].filter((element) => !element.hidden && element.getClientRects().length > 0);
}

function openIntro() {
  if (introDialog.open) return;
  introReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : introButton;
  introDialog.showModal();
  document.documentElement.classList.add("intro-open");
  introButton.setAttribute("aria-expanded", "true");
  introClose.focus({ preventScroll: true });
}

function syncIntroClosed() {
  document.documentElement.classList.remove("intro-open");
  introButton.setAttribute("aria-expanded", "false");
  const target = introReturnFocus && document.contains(introReturnFocus) ? introReturnFocus : introButton;
  if (typeof target.focus === "function") target.focus({ preventScroll: true });
}

function closeIntro() {
  if (!introDialog.open) return;
  introDialog.close();
  syncIntroClosed();
}

introButton.addEventListener("click", openIntro);
introClose.addEventListener("click", closeIntro);
introDialog.addEventListener("close", syncIntroClosed);
introDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  closeIntro();
});
introDialog.addEventListener("click", (event) => {
  if (event.target !== introDialog) return;
  const rect = introDialog.getBoundingClientRect();
  const outside = event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
  if (outside) closeIntro();
});
introDialog.addEventListener("keydown", (event) => {
  if (event.key !== "Tab") return;
  const items = focusableInIntro();
  if (!items.length) {
    event.preventDefault();
    introClose.focus();
    return;
  }
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  if (event.shiftKey && (active === first || !introDialog.contains(active))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (active === last || !introDialog.contains(active))) {
    event.preventDefault();
    first.focus();
  }
});

$("pick-button").addEventListener("click", () => $("file-input").click());
$("file-input").addEventListener("change", (event) => {
  const file = event.target.files && event.target.files[0];
  if (file) loadFile(file);
});
$("clear-button").addEventListener("click", () => clearImage());
$("drop-zone").addEventListener("click", (event) => {
  if (state.pixels || event.target === $("preview-canvas")) return;
  $("file-input").click();
});
$("drop-zone").addEventListener("keydown", (event) => {
  if (event.target !== $("drop-zone") || state.pixels) return;
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    $("file-input").click();
  }
});
$("preview-canvas").addEventListener("click", pickSample);
$("preview-canvas").addEventListener("keydown", (event) => {
  if (!state.pixels || (event.key !== "Enter" && event.key !== " ")) return;
  event.preventDefault();
  const rect = event.currentTarget.getBoundingClientRect();
  pickSample({ clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 });
});
for (const type of ["dragenter", "dragover"]) {
  $("drop-zone").addEventListener(type, (event) => {
    event.preventDefault();
    $("drop-zone").classList.add("is-dragging");
  });
}
for (const type of ["dragleave", "drop"]) {
  $("drop-zone").addEventListener(type, (event) => {
    event.preventDefault();
    $("drop-zone").classList.remove("is-dragging");
  });
}
$("drop-zone").addEventListener("drop", (event) => {
  const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
  if (file) loadFile(file);
});
document.addEventListener("paste", (event) => {
  const items = event.clipboardData && event.clipboardData.items;
  if (!items) return;
  for (const item of items) {
    if (item.kind === "file" && item.type.startsWith("image/")) {
      const file = item.getAsFile();
      if (file) {
        event.preventDefault();
        loadFile(file);
        return;
      }
    }
  }
});
window.addEventListener("pagehide", () => {
  if (state.sourceUrl) URL.revokeObjectURL(state.sourceUrl);
});

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {
      // Offline reopening is an enhancement; local analysis stays available on a normal page load.
    });
  });
}

$("pick-button").focus({ preventScroll: true });
