"""End-to-end test: drives the app in headless Chromium against a mocked Vial keyboard.

Usage:  python3 -m http.server 8765 &   (from the repo root)
        python3 tests/e2e.py [http://localhost:8765/] [chrome-path]
"""
import asyncio, base64, json, lzma, pathlib, sys
from playwright.async_api import async_playwright

URL = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8765/"
CHROME = sys.argv[2] if len(sys.argv) > 2 else None
ROOT = pathlib.Path(__file__).resolve().parent

# VIA-style definition: 2x4 matrix. Key (1,0) has two layout options
# (group 0: option 0 = 1u Ctrl, option 1 = 1.5u Ctrl, which must be hidden).
DEFINITION = {
    "name": "Mock Vial Pad",
    "matrix": {"rows": 2, "cols": 4},
    "layouts": {"keymap": [
        ["0,0", "0,1", "0,2", "0,3"],
        ["1,0\n\n\n0,0", "1,1", "1,2", "1,3"],
        [{"y": 0.5}, {"w": 1.5}, "1,0\n\n\n0,1"],
    ]},
}

def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        check.failed = True
check.failed = False

async def main():
    b64 = base64.b64encode(lzma.compress(json.dumps(DEFINITION).encode())).decode()
    mock = (ROOT / "mock-vial.js").read_text()
    async with async_playwright() as p:
        browser = await p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"]) if CHROME else await p.chromium.launch()
        page = await browser.new_page(viewport={"width": 1300, "height": 900})
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        await page.add_init_script(f"window.__MOCK_VIAL_DEF_B64 = {json.dumps(b64)};\n{mock}")
        await page.goto(URL)
        await page.click("#btn-connect")
        await page.wait_for_selector('.key[data-id="0,0"]', timeout=5000)
        await page.wait_for_timeout(300)

        keys = await page.eval_on_selector_all(".key", "els => els.map(e => e.dataset.id)")
        check(sorted(keys) == sorted(["0,0", "0,1", "0,2", "0,3", "1,0", "1,1", "1,2", "1,3"]), f"layout from embedded Vial definition ({len(keys)} keys)")
        check((await page.inner_text('.key[data-id="0,0"]')).strip() == "Esc", "keymap read: (0,0) is Esc")
        check((await page.inner_text('.key[data-id="1,0"]')).strip() == "LCtrl", "keymap read: (1,0) is LCtrl")
        details = await page.inner_text("#dev-details")
        check("Vial (protocol 6)" in details, "detected Vial protocol 6")

        # Remap (0,1) Q -> F5
        await page.click('.key[data-id="0,1"]')
        await page.fill("#kc-search", "f5")
        await page.click('.kc:has(small:text-is("F5"))')
        await page.wait_for_timeout(200)
        km = await page.evaluate("Array.from(window.__mockVial.keymap)")
        check(km[1] == 0x3E, f"set keycode wrote F5 (0x3E) to matrix 0,1 -> got {hex(km[1])}")

        # Layer 1 shows MO(2) decoded with modern ranges
        await page.click('#layers button:text-is("1")')
        await page.wait_for_timeout(300)
        check((await page.inner_text('.key[data-id="0,1"]')).strip() == "MO(2)", "layer 1 (0,1) decodes as MO(2)")
        check((await page.inner_text('.key[data-id="0,0"]')).strip() == "▽", "layer 1 (0,0) is transparent")

        # Per-key lighting via VialRGB
        await page.click(".tab[data-tab=lighting]")
        await page.wait_for_timeout(100)
        check(await page.is_visible("#underglow-row"), "underglow control shown for unmapped LEDs")
        await page.click('.key[data-id="1,2"]')
        await page.fill("#color-hex", "#ff0000")
        await page.dispatch_event("#color-hex", "change")
        await page.click("[data-light=paint]")
        await page.wait_for_timeout(400)
        mode = await page.evaluate("window.__mockVial.mode.id")
        check(mode == 1, f"switched to VialRGB direct mode (mode={mode})")
        frame = await page.evaluate("window.__mockVial.frame")
        # LED index for (1,2) = 1*4+2 = 6 ; red => hue 0, sat 255, value scaled to max brightness 200
        check(frame[6] == [0, 255, 200], f"LED 6 set to red HSV scaled -> {frame[6]}")
        check(frame[0] == [0, 0, 0], f"unpainted LED 0 off -> {frame[0]}")

        # Effect apply
        await page.select_option("#effect", "2")
        await page.click("#apply-effect")
        await page.wait_for_timeout(200)
        check(await page.evaluate("window.__mockVial.mode.id") == 2, "effect change to Solid color")

        await page.screenshot(path="/tmp/e2e.png", full_page=True)
        check(not errors, "no page errors" + (": " + "; ".join(errors) if errors else ""))
        await browser.close()
    sys.exit(1 if check.failed else 0)

asyncio.run(main())
