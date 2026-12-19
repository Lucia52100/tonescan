#!/usr/bin/env python3
"""Browser acceptance checks for the ToneScope darkroom console.

Run from the repository root with a Python that has Playwright, Pillow and a
Chromium build installed:

    python tests/browser/acceptance.py
    python tests/browser/acceptance.py --capture-dir docs/screenshots

The script owns the static server on 127.0.0.1:8811 and stops it on exit. It
never writes to the application, only optional viewport screenshots to the
explicitly selected capture directory.
"""

from __future__ import annotations

import argparse
import base64
import http.client
import io
import json
import re
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from PIL import Image, ImageDraw
from playwright.sync_api import Error as PlaywrightError
from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[2]
HOST = "127.0.0.1"
PORT = 8811
BASE = f"http://{HOST}:{PORT}"
VIEWPORTS = {"desktop": (1440, 900), "mobile": (390, 844)}
LEGACY_NAMES = ("影调体检台", "读懂影调", "再决定怎么调", "别等拍完才问", "画面有多大")
OLD_CSS = ("#faf9f5", "#f5f4ed", "#f4f1ea", "#e9e2d8", "#d97757", "#ad6148", "terracotta", "ivory paper")


class AcceptanceFailure(AssertionError):
    pass


def check(condition: object, message: str) -> None:
    if not condition:
        raise AcceptanceFailure(message)
    print(f"ok - {message}", flush=True)


def port_open() -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.3)
        return sock.connect_ex((HOST, PORT)) == 0


def http_get(path: str) -> tuple[int, str]:
    conn = http.client.HTTPConnection(HOST, PORT, timeout=8)
    try:
        conn.request("GET", path)
        response = conn.getresponse()
        return response.status, response.read().decode("utf-8")
    finally:
        conn.close()


def rgb_numbers(css_color: str) -> list[int]:
    match = re.match(r"rgba?\((\d+),\s*(\d+),\s*(\d+)", css_color)
    if not match:
        raise AcceptanceFailure(f"expected an opaque rgb() colour, got {css_color!r}")
    return [int(part) for part in match.groups()]


def page_surface_colors(page) -> dict[str, object]:
    return page.evaluate(
        """() => {
          const html = getComputedStyle(document.documentElement);
          const body = getComputedStyle(document.body);
          return {
            bodyBackground: body.backgroundColor,
            bodyColor: body.color,
            colorScheme: html.colorScheme || body.colorScheme,
            overflowX: html.overflowX,
            bodyOverflowX: body.overflowX
          };
        }"""
    )


def assert_dark_chrome(page, label: str) -> None:
    colors = page_surface_colors(page)
    rgb = rgb_numbers(str(colors["bodyBackground"]))
    check(sum(rgb) / 3 < 62, f"{label}: body ground is a deep neutral dark ({colors['bodyBackground']})")
    check("dark" in str(colors["colorScheme"]).lower(), f"{label}: browser controls declare a dark colour scheme")
    check(str(colors["overflowX"]) in ("clip", "hidden"), f"{label}: root clips horizontal overflow")
    check(str(colors["bodyOverflowX"]) in ("clip", "hidden"), f"{label}: body clips horizontal overflow")


def assert_no_horizontal_overflow(page, label: str) -> None:
    report = page.evaluate(
        """() => {
          const vw = document.documentElement.clientWidth;
          const offenders = [];
          for (const el of document.querySelectorAll("body *")) {
            const style = getComputedStyle(el);
            if (style.display === "none" || style.visibility === "hidden") continue;
            if (el.closest(".visually-hidden") || el.classList.contains("skip-link")) continue;
            const rect = el.getBoundingClientRect();
            if (rect.width === 0 || rect.height === 0) continue;
            if (rect.right > vw + 0.75 || rect.left < -0.75) {
              offenders.push({
                tag: el.tagName, id: el.id, cls: String(el.className),
                left: Math.round(rect.left * 10) / 10, right: Math.round(rect.right * 10) / 10
              });
            }
          }
          return {
            vw, innerWidth,
            docScroll: document.documentElement.scrollWidth,
            bodyScroll: document.body.scrollWidth,
            offenders: offenders.slice(0, 8)
          };
        }"""
    )
    check(
        report["docScroll"] <= report["vw"] and report["bodyScroll"] <= report["vw"],
        f"{label}: document width {report['docScroll']} / {report['bodyScroll']} fits client width {report['vw']}",
    )
    check(
        not report["offenders"],
        f"{label}: no visible element extends past the horizontal viewport ({report['offenders']})",
    )


def locator_box(page, selector: str) -> dict[str, float]:
    locator = page.locator(selector)
    check(locator.is_visible(), f"visible {selector}")
    box = locator.bounding_box()
    check(box is not None, f"laid out {selector}")
    return box


def check_inside_viewport(box: dict[str, float], viewport: tuple[int, int], label: str, tolerance: float = 1.5) -> None:
    width, height = viewport
    check(
        box["x"] >= -tolerance and box["y"] >= -tolerance
        and box["x"] + box["width"] <= width + tolerance
        and box["y"] + box["height"] <= height + tolerance,
        f"{label} fits inside {width}×{height}: x={box['x']:.1f}, y={box['y']:.1f}, w={box['width']:.1f}, h={box['height']:.1f}",
    )


def read_heading_texts(page) -> list[str]:
    return [re.sub(r"\s+", " ", text).strip() for text in page.locator("h1,h2,h3,h4,h5,h6").all_text_contents()]


def assert_authored_headings(page, label: str) -> None:
    headings = read_heading_texts(page)
    check(bool(headings) and all(text and re.search(r"[\u4e00-\u9fff]", text) for text in headings), f"{label}: every heading is authored Chinese copy")
    offenders = [text for text in headings if re.search(r"[?？]", text)]
    check(not offenders, f"{label}: no question-style headings ({offenders})")
    check(page.locator("h1").count() == 1, f"{label}: exactly one h1 preserves document outline")


def assert_screenshot_dark(png: bytes, label: str, min_chroma: float = 0.002) -> None:
    image = Image.open(io.BytesIO(png)).convert("RGB")
    width, height = image.size
    pixels = image.tobytes()
    total = width * height
    dark = chroma = warm_paper = 0
    luma_sum = 0.0
    for i in range(0, len(pixels), 3):
        r, g, b = pixels[i], pixels[i + 1], pixels[i + 2]
        luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
        luma_sum += luma
        if luma < 72:
            dark += 1
        high, low = max(r, g, b), min(r, g, b)
        if high >= 115 and high - low >= 42:
            chroma += 1
        if r >= 205 and g >= 190 and b >= 155 and r >= g >= b:
            warm_paper += 1
    mean = luma_sum / total
    dark_ratio, chroma_ratio, warm_ratio = dark / total, chroma / total, warm_paper / total
    check(mean < 72, f"{label}: real pixels are predominantly dark (mean luma {mean:.1f}/255)")
    check(dark_ratio > 0.55, f"{label}: most pixels sit in deep surfaces ({dark_ratio:.0%})")
    check(warm_ratio < 0.025, f"{label}: warm ivory paper is gone ({warm_ratio:.2%} pale warm pixels)")
    check(chroma_ratio > min_chroma, f"{label}: colour appears as measured image signals ({chroma_ratio:.1%} chromatic pixels)")


def watch_page(page) -> dict[str, list[str]]:
    errors: dict[str, list[str]] = {"console": [], "page": [], "failed": [], "external": []}
    page.on("console", lambda msg: errors["console"].append(msg.text) if msg.type == "error" else None)
    page.on("pageerror", lambda exc: errors["page"].append(str(exc)))
    page.on("requestfailed", lambda request: errors["failed"].append(f"{request.method} {request.url}: {request.failure}"))
    page.on(
        "request",
        lambda request: errors["external"].append(request.url)
        if request.url.startswith(("http://", "https://")) and not request.url.startswith(BASE)
        else None,
    )
    return errors


def screenshot_png(page) -> bytes:
    """Capture the visible tab without Playwright's injected scrollbar stylesheet."""
    session = page.context.new_cdp_session(page)
    try:
        result = session.send(
            "Page.captureScreenshot",
            {"format": "png", "fromSurface": True, "captureBeyondViewport": False},
        )
    finally:
        session.detach()
    return base64.b64decode(result["data"])


def assert_clean(errors: dict[str, list[str]], label: str) -> None:
    check(not errors["console"], f"{label}: no console errors ({errors['console'][:2]})")
    check(not errors["page"], f"{label}: no uncaught page errors ({errors['page'][:2]})")
    check(not errors["failed"], f"{label}: no failed resource requests ({errors['failed'][:2]})")
    check(not errors["external"], f"{label}: only same-origin requests left the page ({errors['external'][:2]})")


def make_fallback_fixture(directory: str) -> tuple[Path, tuple[int, int]]:
    path = Path(directory) / "tone-scan-fallback.png"
    width, height = 640, 420
    image = Image.new("RGB", (width, height), (10, 19, 31))
    draw = ImageDraw.Draw(image)
    for y in range(height):
        t = y / (height - 1)
        draw.line([(0, y), (width, y)], fill=(int(8 + 25 * t), int(19 + 35 * t), int(32 + 40 * t)))
    draw.ellipse((400, 48, 530, 178), fill=(255, 193, 104))
    draw.polygon([(0, 360), (180, 150), (360, 360)], fill=(20, 35, 49))
    draw.polygon([(220, 360), (430, 190), (640, 360)], fill=(24, 48, 62))
    draw.rectangle((0, 360, width, height), fill=(4, 11, 18))
    draw.rectangle((250, 320, 400, 345), fill=(0, 206, 208))
    draw.rectangle((60, 70, 120, 95), fill=(240, 248, 250))
    image.save(path, format="PNG")
    return path, (width, height)


def run(capture_dir: Path | None) -> None:
    if port_open():
        raise AcceptanceFailure(f"port {PORT} is already serving; refusing to reuse or stop an unknown process")

    server = subprocess.Popen(
        [sys.executable, "-m", "http.server", str(PORT), "--bind", HOST, "--directory", str(ROOT)],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    temp_ctx = tempfile.TemporaryDirectory(prefix="tonescan-acceptance-")
    try:
        deadline = time.monotonic() + 10
        while not port_open():
            if server.poll() is not None:
                raise AcceptanceFailure(f"static server exited early with {server.returncode}")
            if time.monotonic() > deadline:
                raise AcceptanceFailure("static server did not start on port 8811")
            time.sleep(0.08)

        demo = ROOT.parent / ".work" / "tonescan_demo.png"
        if demo.is_file():
            fixture, (fixture_w, fixture_h) = demo, Image.open(demo).size
            print(f"info - using existing demo {fixture} ({fixture_w}×{fixture_h})", flush=True)
        else:
            fixture, (fixture_w, fixture_h) = make_fallback_fixture(temp_ctx.name)
            print(f"info - generated fallback fixture {fixture}", flush=True)

        capture_dir = capture_dir.resolve() if capture_dir else None
        if capture_dir:
            capture_dir.mkdir(parents=True, exist_ok=True)

        def capture(page, name: str) -> None:
            if capture_dir:
                (capture_dir / name).write_bytes(screenshot_png(page))

        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            try:
                desktop = browser.new_context(
                    viewport={"width": VIEWPORTS["desktop"][0], "height": VIEWPORTS["desktop"][1]},
                    device_scale_factor=1,
                    locale="zh-CN",
                )
                page = desktop.new_page()
                page.set_default_timeout(9000)
                errors = watch_page(page)
                response = page.goto(f"{BASE}/index.html", wait_until="networkidle")
                check(response is not None and response.ok, "home: document responds successfully on the isolated port")
                page.evaluate("document.fonts.ready.then(() => true)")

                # Copy and public metadata were actually rewritten, not painted over.
                html = page.content()
                body_text = page.locator("body").text_content() or ""
                title = page.title()
                description = page.locator('meta[name="description"]').get_attribute("content") or ""
                meta_theme = (page.locator('meta[name="theme-color"]').get_attribute("content") or "").lower()
                check("ToneScope" in title and len(title) > 18, f"home: rewritten title names the tool and its value ({title})")
                check(len(description) >= 55, f"home: meta description is a complete sentence ({len(description)} chars)")
                for legacy in LEGACY_NAMES + ("影调体检台", "影调体检", "暖象牙", "陶土", "纸本"):
                    check(legacy not in html and legacy not in title and legacy not in description, f"home: legacy wording absent from DOM/title/meta ({legacy})")
                assert_authored_headings(page, "home desktop")
                status, manifest_text = http_get("/manifest.webmanifest")
                check(status == 200, "PWA manifest is served")
                manifest = json.loads(manifest_text)
                check("ToneScope" in manifest["name"] and manifest["name"] != "影调体检台 ToneScope", f"manifest: rewritten product name ({manifest['name']})")
                check(manifest["short_name"] and manifest["short_name"] not in ("影调体检台",), f"manifest: rewritten short name ({manifest['short_name']})")
                check(len(manifest["description"]) >= 30 and manifest.get("description") != "本地离线影调分析工具，提供 RGB 直方图、影调区间、通道溢出与像素取样。原图不上传。", "manifest: rewritten description")
                check(manifest["theme_color"].lower() != "#0b1210" and meta_theme == manifest["theme_color"].lower(), f"manifest and meta theme colour agree on the new ink ground ({manifest['theme_color']})")

                _, home_css = http_get("/styles.css")
                lowered = home_css.lower()
                old_hits = [colour for colour in OLD_CSS if colour in lowered]
                check(not old_hits, f"home CSS: old warm-paper tokens are gone ({old_hits})")
                check("--" in home_css and "var(--" in home_css, "home CSS: colour roles are token driven")
                assert_dark_chrome(page, "home desktop")
                assert_no_horizontal_overflow(page, "home desktop default")

                # The first paint is the instrument itself, not a marketing hero.
                check(page.locator(".hero").count() == 0, "home: no marketing hero wrapper remains")
                pick_box = locator_box(page, "#pick-button")
                drop_box = locator_box(page, "#drop-zone")
                readout_box = locator_box(page, "#readout-card")
                empty_box = locator_box(page, "#results-empty")
                check_inside_viewport(drop_box, VIEWPORTS["desktop"], "default upload zone")
                check_inside_viewport(pick_box, VIEWPORTS["desktop"], "default choose-photo button")
                check(pick_box["y"] < 380, f"home desktop: primary action starts high on first paint (y={pick_box['y']:.0f})")
                check(readout_box["y"] < 300 and empty_box["y"] < 520, "home desktop: result region is on the first screen before any scroll")
                intro = page.get_by_role("button", name="工具介绍", exact=True)
                check(intro.count() == 1 and intro.is_visible(), "header: small 工具介绍 button is visible")
                intro_box = locator_box(page, "#intro-button")
                intro_font = page.locator("#intro-button").evaluate("el => parseFloat(getComputedStyle(el).fontSize)")
                check(intro_box["y"] < 70 and intro_box["height"] <= 44 and intro_font <= 14, "header: tool introduction stays a small utility control")
                check(intro.get_attribute("aria-haspopup") == "dialog" and intro.get_attribute("aria-controls") == "tool-intro", "intro trigger exposes dialog relationship")
                check(intro.get_attribute("aria-expanded") == "false", "intro trigger starts collapsed")
                dialog = page.locator("#tool-intro")
                check(not dialog.is_visible() and dialog.get_attribute("open") is None, "intro is closed on first paint and never gates the tool")

                # Modal dialog: semantics, long-form copy, focus trap, Esc, backdrop, close controls and scroll lock.
                intro.click()
                check(dialog.is_visible() and dialog.evaluate("el => el.open === true"), "intro opens as a native modal dialog")
                check(dialog.get_attribute("aria-modal") == "true", "intro dialog declares aria-modal")
                labelledby = dialog.get_attribute("aria-labelledby") or ""
                describedby = dialog.get_attribute("aria-describedby") or ""
                check(labelledby and page.locator(f"#{labelledby}").inner_text().strip(), "intro dialog has a resolvable accessible name")
                check(describedby and len(page.locator(f"#{describedby}").inner_text().strip()) > 30, "intro dialog has a resolvable accessible description")
                check(intro.get_attribute("aria-expanded") == "true", "intro trigger reports expanded while open")
                check(dialog.evaluate("el => el.contains(document.activeElement)"), f"intro moves focus inside on open ({page.evaluate('document.activeElement.id')})")
                dialog_text = re.sub(r"\s+", " ", dialog.inner_text())
                check(len(dialog_text) > 650, f"intro carries substantive long-form reference copy ({len(dialog_text)} chars)")
                for term in ("用途", "指标", "边界", "RGB 直方图", "最近秩", "P5", "P95", "0.05%", "1%", "RAW", "sRGB", "960", "alpha", "不上传", "离线", "白平衡", "5 × 5"):
                    check(term in dialog_text, f"intro copy covers {term}")
                check(not re.search(r"[?？]", " ".join(page.locator("#tool-intro h2, #tool-intro h3").all_text_contents())), "intro headings are statements rather than questions")
                check(page.locator("#tool-intro a[href='docs/GUIDE.html']").count() == 1, "intro links to the complete standalone reference")
                scroll_lock = page.evaluate(
                    """() => {
                      const hs = getComputedStyle(document.documentElement);
                      const bs = getComputedStyle(document.body);
                      return {html: hs.overflowY, body: bs.overflowY};
                    }"""
                )
                check("hidden" in (scroll_lock["html"], scroll_lock["body"]), f"intro locks background scrolling ({scroll_lock})")
                y_before = page.evaluate("window.scrollY")
                page.mouse.move(4, 4)
                page.mouse.wheel(0, 480)
                page.wait_for_timeout(120)
                check(page.evaluate("window.scrollY") == y_before, "intro: wheel over backdrop does not move the background page")
                check(dialog.evaluate("el => el.contains(document.activeElement)"), "intro: pointer on backdrop does not steal focus")
                assert_no_horizontal_overflow(page, "intro desktop open")
                capture(page, "desktop-intro.png")
                for index in range(14):
                    page.keyboard.press("Tab")
                    check(dialog.evaluate("el => el.contains(document.activeElement)"), f"intro: Tab {index + 1} stays inside the modal")
                for index in range(8):
                    page.keyboard.press("Shift+Tab")
                    check(dialog.evaluate("el => el.contains(document.activeElement)"), f"intro: Shift+Tab {index + 1} stays inside the modal")
                page.keyboard.press("Escape")
                expect(page.locator("#tool-intro")).not_to_be_visible()
                expect(page.locator("#intro-button")).to_be_focused()
                check(intro.get_attribute("aria-expanded") == "false", "Esc closes intro and clears aria-expanded")
                check(not dialog.is_visible(), "Esc closes intro")
                unlocked = page.evaluate(
                    """() => {
                      const hs = getComputedStyle(document.documentElement);
                      const bs = getComputedStyle(document.body);
                      return {html: hs.overflowY, body: bs.overflowY};
                    }"""
                )
                check("hidden" not in (unlocked["html"], unlocked["body"]), "closing intro releases background scrolling")

                intro.focus()
                page.keyboard.press("Enter")
                check(dialog.is_visible(), "intro reopens from the keyboard")
                dialog.locator("#intro-close").click()
                expect(page.locator("#tool-intro")).not_to_be_visible()
                expect(page.locator("#intro-button")).to_be_focused()
                check(True, "close button dismisses intro and returns focus to its trigger")

                intro.click()
                check(dialog.is_visible(), "intro opens for backdrop test")
                modal_box = dialog.bounding_box()
                if not modal_box:
                    raise AcceptanceFailure("open intro has no bounding box")
                check(modal_box["x"] > 12 and modal_box["y"] > 12, "intro leaves a clickable backdrop margin")
                page.mouse.click(5, 5)
                expect(page.locator("#tool-intro")).not_to_be_visible()
                expect(page.locator("#intro-button")).to_be_focused()
                check(True, "backdrop click dismisses intro and returns focus to its trigger")
                assert_clean(errors, "home desktop modal flow")

                # Invalid input stays local and uses the rewritten recovery copy.
                page.locator("#file-input").set_input_files(str(ROOT / "package.json"))
                page.wait_for_selector("#toast:not([hidden])")
                toast = page.locator("#toast").inner_text()
                check(6 <= len(toast) <= 120 and not re.search(r"[?？]", toast), f"invalid file: concise, statement-style error ({toast})")
                check(page.locator("#results").is_hidden() and page.locator("#results-empty").is_visible(), "invalid file: previous empty readout remains intact")
                assert_clean(errors, "invalid file recovery")

                # Core analysis through the real browser: upload, draw, report, sample, clear.
                page.locator("#file-input").set_input_files(str(fixture))
                expect(page.locator("#results")).to_be_visible()
                expect(page.locator("#stat-mean")).not_to_have_text("")
                check(page.locator("#toast").is_hidden(), "valid load clears the stale error toast")
                check(page.locator("#preview-canvas").is_visible() and page.locator("#clear-button").is_visible(), "valid image: preview and remove action appear")
                file_line = page.locator("#file-line").inner_text()
                check(fixture.name in file_line and f"{fixture_w} × {fixture_h}" in file_line, f"valid image: file line reports original dimensions ({file_line})")
                check("已读取" in page.locator("#status-pill").inner_text(), "valid image: status changes from waiting to read")
                stats = {
                    key: page.locator(f"#{key}").inner_text().strip()
                    for key in ("stat-p50", "stat-mean", "stat-range", "stat-class", "summary-text", "analysis-note")
                }
                check(stats["stat-p50"].isdigit() and 0 <= int(stats["stat-p50"]) <= 255, f"readout: P50 is an integer code value ({stats['stat-p50']})")
                check(bool(re.fullmatch(r"\d+\.\d", stats["stat-mean"])) and 0 <= float(stats["stat-mean"]) <= 255, f"readout: mean encoded luma is rendered ({stats['stat-mean']})")
                check(bool(re.fullmatch(r"\d+ 级", stats["stat-range"])), f"readout: P5–P95 contrast range is rendered ({stats['stat-range']})")
                check(stats["stat-class"] in ("偏平", "适中", "较高"), f"readout: descriptive contrast class is rendered ({stats['stat-class']})")
                check(len(stats["summary-text"]) > 20 and "P5–P95" in stats["summary-text"] and not re.search(r"[?？]", stats["summary-text"]), "readout: summary is a complete statement with its contrast range")
                check(f"{fixture_w} × {fixture_h}" in stats["analysis-note"] and "alpha" in stats["analysis-note"], "readout: sampling note retains source size and alpha boundary")
                for key in ("tone-shadows", "tone-mids", "tone-highlights", "clip-highlights", "clip-white", "clip-shadows", "clip-black", "channel-r", "channel-g", "channel-b", "delta-r", "delta-b"):
                    check(page.locator(f"#{key}").inner_text().strip() not in ("", "—"), f"readout: {key} is populated by the analyser")
                check(page.locator("#findings li").count() >= 1, "readout: generated findings render as a list")
                hist_info = page.evaluate(
                    """() => {
                      const c = document.getElementById('hist-canvas');
                      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
                      let opaque = 0, signal = 0;
                      for (let i = 0; i < d.length; i += 4) {
                        if (d[i + 3] > 240) opaque += 1;
                        const hi = Math.max(d[i], d[i + 1], d[i + 2]);
                        const lo = Math.min(d[i], d[i + 1], d[i + 2]);
                        if (hi > 90 && hi - lo > 25) signal += 1;
                      }
                      return {width: c.width, height: c.height, opaque: opaque / (d.length / 4), signal: signal / (d.length / 4)};
                    }"""
                )
                check(hist_info["width"] >= 600 and hist_info["height"] >= 180, f"histogram: canvas has analyser resolution ({hist_info['width']}×{hist_info['height']})")
                check(hist_info["opaque"] > 0.95 and hist_info["signal"] > 0.006, f"histogram: real trace and scope ground are drawn (signal {hist_info['signal']:.1%})")
                preview_info = page.evaluate(
                    """() => {
                      const c = document.getElementById('preview-canvas');
                      const p = c.getContext('2d').getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data;
                      return {width: c.width, height: c.height, alpha: p[3]};
                    }"""
                )
                check(preview_info["width"] > 100 and preview_info["height"] > 80 and preview_info["alpha"] == 255, f"preview: analysis canvas has real pixels ({preview_info['width']}×{preview_info['height']})")
                loaded_pick = locator_box(page, "#pick-button")
                loaded_clear = locator_box(page, "#clear-button")
                loaded_preview = locator_box(page, "#preview-canvas")
                readout_head = locator_box(page, "#readout-title")
                summary_box = locator_box(page, "#summary-text")
                hist_box = locator_box(page, "#hist-canvas")
                check_inside_viewport(loaded_pick, VIEWPORTS["desktop"], "loaded choose-photo button")
                check_inside_viewport(loaded_clear, VIEWPORTS["desktop"], "loaded remove button")
                check_inside_viewport(loaded_preview, VIEWPORTS["desktop"], "loaded photo preview")
                check(readout_head["y"] < 330 and summary_box["y"] + summary_box["height"] <= VIEWPORTS["desktop"][1], "loaded desktop: status and summary are above the fold")
                check(hist_box["y"] < VIEWPORTS["desktop"][1] and hist_box["y"] + hist_box["height"] <= VIEWPORTS["desktop"][1] + 1, f"loaded desktop: the complete RGB histogram is visible on first paint (bottom y={hist_box['y'] + hist_box['height']:.0f})")
                assert_no_horizontal_overflow(page, "home desktop loaded")
                assert_screenshot_dark(screenshot_png(page), "desktop loaded viewport")
                capture(page, "desktop-loaded.png")

                preview_box = locator_box(page, "#preview-canvas")
                page.mouse.click(preview_box["x"] + preview_box["width"] * 0.56, preview_box["y"] + preview_box["height"] * 0.46)
                page.wait_for_selector("#sample-card:not([hidden])")
                sample_hex = page.locator("#sample-hex").inner_text().strip()
                sample_rgb = page.locator("#sample-rgb").inner_text().strip()
                rgb_match = re.search(r"RGB (\d+), (\d+), (\d+)", sample_rgb)
                check(re.fullmatch(r"#[0-9A-F]{6}", sample_hex) is not None and rgb_match is not None, f"sampling: preview click reports HEX and RGB ({sample_hex}; {sample_rgb})")
                check("编码亮度" in sample_rgb and re.search(r"X \d+", page.locator("#sample-xy").inner_text()) and re.search(r"Y \d+", page.locator("#sample-xy").inner_text()), "sampling: coordinates and encoded luma are labelled")
                check("5 × 5" in page.locator("#sample-note").inner_text(), "sampling: neighbourhood explanation stays factual")
                swatch = page.evaluate(
                    """() => Array.from(document.getElementById('sample-swatch').getContext('2d').getImageData(26, 26, 1, 1).data)"""
                )
                check(sample_hex == "#{:02X}{:02X}{:02X}".format(*swatch[:3]) and swatch[3] == 255, "sampling: colour swatch matches the sampled pixel")
                assert_clean(errors, "desktop analysis and sampling")

                page.locator("#clear-button").click()
                expect(page.locator("#results")).to_be_hidden()
                expect(page.locator("#clear-button")).to_be_hidden()
                check(page.locator("#results-empty").is_visible() and page.locator("#empty-state").is_visible() and page.locator("#preview-canvas").is_hidden(), "clear: image, preview, sample and readout are released")
                check(page.locator("#status-pill").inner_text().strip() != "" and fixture.name not in page.locator("#file-line").inner_text(), "clear: status and file line no longer describe the removed photo")
                assert_no_horizontal_overflow(page, "home desktop after clear")

                # PWA: a fresh cache version owns the new shell, and the tool still analyses a local image offline.
                for _ in range(120):
                    if page.evaluate("Boolean(navigator.serviceWorker && navigator.serviceWorker.controller)"):
                        break
                    page.wait_for_timeout(100)
                else:
                    raise AcceptanceFailure("PWA: service worker did not take control in time")
                page.wait_for_timeout(250)
                cache_report = page.evaluate(
                    """async () => {
                      const names = await caches.keys();
                      const namesake = names.find(name => name.startsWith("tonescan-static-"));
                      if (!namesake) return {names, entries: [], css: ""};
                      const cache = await caches.open(namesake);
                      const requests = await cache.keys();
                      const css = await cache.match("./styles.css");
                      return {names, entries: requests.map(request => new URL(request.url).pathname), css: css ? await css.text() : ""};
                    }"""
                )
                check(bool(cache_report["names"]) and all("v1.0.0-r2" not in name for name in cache_report["names"]), f"PWA: previous cache version is retired ({cache_report['names']})")
                check(len(cache_report["entries"]) >= 13 and "/src/app.js" in cache_report["entries"] and "/docs/guide.css" in cache_report["entries"], f"PWA: precache holds the complete app shell ({len(cache_report['entries'])} entries)")
                check(cache_report["css"].strip() == home_css.strip(), "PWA: cached stylesheet matches the redesigned CSS byte for byte")

                desktop.set_offline(True)
                page.reload(wait_until="load", timeout=15000)
                page.wait_for_selector("#pick-button", state="visible")
                assert_dark_chrome(page, "offline reload")
                check(page.locator("#drop-zone").is_visible() and page.locator("#results-empty").is_visible(), "offline: refreshed shell paints the upload and readout bays")
                page.locator("#file-input").set_input_files(str(fixture))
                expect(page.locator("#results")).to_be_visible()
                expect(page.locator("#stat-mean")).not_to_have_text("")
                check(page.locator("#findings li").count() >= 1 and page.locator("#hist-canvas").is_visible(), "offline: local image analysis and histogram still run without a network")
                assert_clean(errors, "offline PWA flow")
                desktop.set_offline(False)

                # Standalone guide: rewritten long-form facts, dark console and responsive layout.
                guide = desktop.new_page()
                guide.set_default_timeout(9000)
                guide_errors = watch_page(guide)
                guide_response = guide.goto(f"{BASE}/docs/GUIDE.html", wait_until="networkidle")
                check(guide_response is not None and guide_response.ok, "guide: standalone page responds")
                guide_copy = guide.locator("body").text_content() or ""
                _, guide_css = http_get("/docs/guide.css")
                guide_old = [colour for colour in OLD_CSS if colour in guide_css.lower()]
                check(not guide_old, f"guide CSS: old warm-paper palette is gone ({guide_old})")
                check("影调体检台" not in guide.content() and "读懂影调" not in guide_copy, "guide: legacy name and headline are gone")
                assert_authored_headings(guide, "guide desktop")
                check("公式" in guide.title(), "guide: title names its purpose")
                for fact in ("0.2126", "0.7152", "0.0722", "960", "alpha", "16", "√", "P1", "P5", "P50", "P95", "P99", "⌈", "64", "191", "192", "0.05%", "1%", "0.1%", "meanR", "5 × 5", "白平衡", "RAW", "sRGB", "CSP", "connect-src", "Service Worker", "透明", "不是"):
                    check(fact in guide_copy, f"guide preserves technical fact or boundary: {fact}")
                assert_dark_chrome(guide, "guide desktop")
                assert_no_horizontal_overflow(guide, "guide desktop")
                guide_shot = screenshot_png(guide)
                assert_screenshot_dark(guide_shot, "guide desktop viewport", min_chroma=0.0003)
                if capture_dir:
                    (capture_dir / "guide-desktop.png").write_bytes(guide_shot)
                assert_clean(guide_errors, "guide desktop")
                guide.close()

                # Mobile is a separate context and layout, not a scaled-down desktop.
                mobile = browser.new_context(
                    viewport={"width": VIEWPORTS["mobile"][0], "height": VIEWPORTS["mobile"][1]},
                    device_scale_factor=1,
                    is_mobile=True,
                    has_touch=True,
                    locale="zh-CN",
                )
                mobile_page = mobile.new_page()
                mobile_page.set_default_timeout(9000)
                mobile_errors = watch_page(mobile_page)
                mobile_response = mobile_page.goto(f"{BASE}/index.html", wait_until="networkidle")
                check(mobile_response is not None and mobile_response.ok, "mobile: home responds")
                mobile_page.evaluate("document.fonts.ready.then(() => true)")
                assert_authored_headings(mobile_page, "home mobile")
                assert_dark_chrome(mobile_page, "home mobile")
                assert_no_horizontal_overflow(mobile_page, "home mobile default")
                m_pick = locator_box(mobile_page, "#pick-button")
                m_drop = locator_box(mobile_page, "#drop-zone")
                m_readout = locator_box(mobile_page, "#readout-card")
                m_empty = locator_box(mobile_page, "#results-empty")
                check_inside_viewport(m_drop, VIEWPORTS["mobile"], "mobile default upload zone")
                check_inside_viewport(m_pick, VIEWPORTS["mobile"], "mobile default choose-photo button")
                check(m_readout["y"] < VIEWPORTS["mobile"][1] - 90 and m_empty["y"] < VIEWPORTS["mobile"][1], f"mobile default: readout begins on the first screen (card y={m_readout['y']:.0f})")
                check(m_pick["width"] >= 120, "mobile: primary target keeps a comfortable touch width")
                m_intro = mobile_page.get_by_role("button", name="工具介绍", exact=True)
                check(m_intro.is_visible(), "mobile: tool introduction remains in the header")
                m_intro_box = locator_box(mobile_page, "#intro-button")
                check(m_intro_box["height"] >= 36 and m_intro_box["height"] <= 44, "mobile: header utility keeps an accessible touch height without becoming a CTA")

                mobile_page.locator("#file-input").set_input_files(str(fixture))
                expect(mobile_page.locator("#results")).to_be_visible()
                expect(mobile_page.locator("#stat-mean")).not_to_have_text("")
                assert_no_horizontal_overflow(mobile_page, "home mobile loaded")
                m_box_load = locator_box(mobile_page, "#load-card")
                m_box_read = locator_box(mobile_page, "#readout-card")
                check(abs(m_box_load["x"] - m_box_read["x"]) < 2 and m_box_read["y"] >= m_box_load["y"] + m_box_load["height"] - 1, "mobile: input and readout stack as separate full-width bays rather than desktop columns squeezed together")
                check(m_box_read["y"] < VIEWPORTS["mobile"][1], f"mobile loaded: readout region still begins within first screen (y={m_box_read['y']:.0f})")
                m_mobile_shot = screenshot_png(mobile_page)
                assert_screenshot_dark(m_mobile_shot, "mobile loaded viewport")
                if capture_dir:
                    (capture_dir / "mobile-loaded.png").write_bytes(m_mobile_shot)
                # A second honest viewport shows the mobile readout itself, still without stitching a long page.
                mobile_page.locator("#readout-card").scroll_into_view_if_needed()
                mobile_page.wait_for_timeout(120)
                capture(mobile_page, "mobile-readout.png")
                assert_no_horizontal_overflow(mobile_page, "home mobile readout in view")
                mobile_page.evaluate("window.scrollTo(0, 0)")
                mobile_page.wait_for_timeout(80)

                m_intro.click()
                m_dialog = mobile_page.locator("#tool-intro")
                check(m_dialog.is_visible() and m_dialog.get_attribute("open") is not None, "mobile: intro opens in the top layer")
                m_modal_box = locator_box(mobile_page, "#tool-intro")
                check_inside_viewport(m_modal_box, VIEWPORTS["mobile"], "mobile intro dialog")
                check(m_dialog.evaluate("el => el.contains(document.activeElement)"), "mobile intro: focus enters the modal")
                m_dialog_metrics = mobile_page.locator("#intro-scroll").evaluate(
                    """el => {
                      const style = getComputedStyle(el);
                      return {overflowY: style.overflowY, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight};
                    }"""
                )
                check(m_dialog_metrics["overflowY"] in ("auto", "scroll") and m_dialog_metrics["scrollHeight"] > m_dialog_metrics["clientHeight"], "mobile intro: the reference scroll region is contained inside the dialog instead of stretching the page")
                assert_no_horizontal_overflow(mobile_page, "mobile intro open")
                capture(mobile_page, "mobile-intro.png")
                y_before = mobile_page.evaluate("window.scrollY")
                mobile_page.mouse.move(3, 3)
                mobile_page.mouse.wheel(0, 500)
                mobile_page.wait_for_timeout(120)
                check(mobile_page.evaluate("window.scrollY") == y_before, "mobile intro: background stays fixed under wheel gestures")
                mobile_page.keyboard.press("Escape")
                expect(mobile_page.locator("#tool-intro")).not_to_be_visible()
                expect(mobile_page.locator("#intro-button")).to_be_focused()
                check(True, "mobile intro: Esc closes and focus returns to the trigger")
                mobile_page.evaluate("window.scrollTo({top: 140, left: 0, behavior: 'instant'})")
                mobile_page.wait_for_timeout(120)
                check(mobile_page.evaluate("window.scrollY") > 0, "mobile: page scroll resumes after closing the intro")
                assert_clean(mobile_errors, "home mobile")

                m_guide = mobile.new_page()
                m_guide.set_default_timeout(9000)
                m_guide_errors = watch_page(m_guide)
                m_guide.goto(f"{BASE}/docs/GUIDE.html", wait_until="networkidle")
                assert_authored_headings(m_guide, "guide mobile")
                assert_dark_chrome(m_guide, "guide mobile")
                assert_no_horizontal_overflow(m_guide, "guide mobile")
                m_guide_shot = screenshot_png(m_guide)
                assert_screenshot_dark(m_guide_shot, "guide mobile viewport", min_chroma=0.0002)
                if capture_dir:
                    (capture_dir / "guide-mobile.png").write_bytes(m_guide_shot)
                assert_clean(m_guide_errors, "guide mobile")
                m_guide.close()
                mobile.close()
                desktop.close()
            finally:
                browser.close()
    finally:
        if server.poll() is None:
            server.terminate()
            try:
                server.wait(timeout=6)
            except subprocess.TimeoutExpired:
                server.kill()
                server.wait(timeout=6)
        temp_ctx.cleanup()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--capture-dir", type=Path, default=None, help="write real viewport screenshots to this directory")
    args = parser.parse_args()
    try:
        run(args.capture_dir)
    except AcceptanceFailure as failure:
        print(f"FAIL - {failure}", flush=True)
        return 1
    except PlaywrightError as error:
        print(f"FAIL - browser action error: {error}", flush=True)
        return 1
    print("PASS - ToneScope darkroom console browser acceptance", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
