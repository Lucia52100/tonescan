const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const exists = (rel) => fs.existsSync(path.join(root, rel));

test("strict CSP keeps ToneScope local and forbids inline code or connections", () => {
  const html = read("index.html");
  const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  for (const directive of ["default-src 'self'", "script-src 'self'", "style-src 'self'", "connect-src 'none'", "object-src 'none'", "base-uri 'none'"]) {
    assert.ok(csp.includes(directive), directive);
  }
  assert.ok(!/\sstyle=/.test(html));
  assert.ok(!/\son[a-z]+=/i.test(html));
  assert.equal((html.match(/<script\b/g) || []).length, 1);
  assert.match(html, /<script type="module" src="src\/app\.js"><\/script>/);
  const app = read("src/app.js");
  assert.doesNotMatch(app, /\b(fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|localStorage|sessionStorage|indexedDB)\b/);
  assert.doesNotMatch(app, /\.innerHTML\s*=/);
  assert.match(app, /textContent\s*=/);
  assert.match(app, /serviceWorker\.register\("\.\/sw\.js"\)/);
});

test("analysis module stays pure and browser app imports its calculation seam", () => {
  const analysis = read("src/analysis.js");
  assert.doesNotMatch(analysis, /\b(document|window|fetch|XMLHttpRequest|localStorage|URL\.createObjectURL)\b/);
  assert.match(analysis, /export function analyzePixels/);
  const app = read("src/app.js");
  assert.match(app, /from "\.\/analysis\.js"/);
  assert.match(app, /URL\.createObjectURL/);
  assert.doesNotMatch(app, /FileReader/);
});

test("PWA manifest is complete, local and matches generated icon dimensions", () => {
  const manifest = JSON.parse(read("manifest.webmanifest"));
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.start_url, "./");
  assert.equal(manifest.scope, "./");
  assert.equal(manifest.icons.length, 2);
  for (const name of ["assets/favicon.svg", "assets/icon-192.png", "assets/icon-512.png", "assets/apple-touch-icon.png"]) assert.ok(exists(name), name);
  for (const icon of manifest.icons) {
    const bytes = fs.readFileSync(path.join(root, icon.src));
    assert.equal(bytes.subarray(1, 4).toString("ascii"), "PNG");
    assert.equal(bytes.readUInt32BE(16), Number(icon.sizes.split("x")[0]));
    assert.equal(bytes.readUInt32BE(20), Number(icon.sizes.split("x")[1]));
  }
});

test("offline shell precaches every app resource in the same origin", () => {
  const sw = read("sw.js");
  assert.match(sw, /tonescan-static-v1\.1\.0-darkroom-r2/);
  const block = sw.match(/const PRECACHE = \[([\s\S]+?)\];/)[1];
  const entries = [...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.equal(entries.length, 13);
  for (const entry of entries) {
    assert.ok(!/^[a-z]+:/i.test(entry), entry);
    if (entry === "./") continue;
    assert.ok(exists(entry.slice(2)), entry);
  }
  assert.ok(entries.includes("./src/app.js") && entries.includes("./src/analysis.js") && entries.includes("./docs/GUIDE.html"));
  assert.ok(entries.includes("./assets/favicon.svg"));
  assert.ok(entries.includes("./assets/fonts/noto-sans-sc.woff2"));
  assert.ok(!entries.includes("./assets/fonts/noto-serif-sc.woff2"));
  assert.match(sw, /url\.origin !== self\.location\.origin/);
  assert.match(sw, /const CACHE_PREFIX = "tonescan-static-";/);
  assert.match(sw, /names\.filter\(\(name\) => name\.startsWith\(CACHE_PREFIX\) && name !== CACHE_NAME\)/);
});

test("delivery pages are Chinese, responsive and self contained", () => {
  const html = read("index.html");
  assert.match(html, /<html lang="zh-CN">/);
  assert.match(html, /name="viewport" content="width=device-width,initial-scale=1"/);
  for (const id of ["workspace", "drop-zone", "file-input", "preview-canvas", "hist-canvas", "results", "findings", "live-status", "toast"]) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
  assert.ok(exists("styles.css") && exists("docs/GUIDE.html") && exists("docs/guide.css"));
  assert.ok(exists("README.md") && exists("CHANGELOG.md") && exists("LICENSE"));
  const gauge = read("docs/GUIDE.html");
  assert.ok(!/<script\b/i.test(gauge));
  assert.match(gauge, /不是/);
  const readme = read("README.md");
  assert.match(readme, /^# ToneScope 影调分析台/m);
  for (const legacy of ["影调体检台", "读懂影调", "再决定怎么调"]) assert.ok(!readme.includes(legacy), legacy);
});
