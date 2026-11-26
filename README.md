# Keyboard Config

An open-source keyboard configurator that runs in your browser. It remaps keys and sets per-key RGB lighting over [WebHID](https://developer.mozilla.org/en-US/docs/Web/API/WebHID_API). You don't need the vendor's software, an installer or an account.

**Live app:** https://electroluminescent.github.io/keyboard-config/

## Features

- **Key remapping** across layers. You can pick keycodes from a searchable palette, press a physical key to assign it, or enter a raw firmware code.
- **Per-key lighting** with paint, box-select, eyedropper, fill, rainbow, gradient, random and colour-by-key-type tools. Changes reach the keyboard live, and you can control underglow (unmapped) LEDs separately.
- **Firmware effects** (mode, brightness, speed, colour), and you can save them to the keyboard's memory.
- **Profiles:** export or import JSON. Colours also persist per device in the browser.
- **Auto-scan:** runs automatically when no driver recognises a keyboard. It reads every interface's report descriptor (report IDs and exact lengths), listens for traffic, reads feature reports and tries read-only handshakes (QMK VIA/Vial, Logitech HID++). Then it recommends the interface and report settings to use and can draft a device spec from them.
- **Protocol Lab:** lists every HID interface, sends and receives raw output and feature reports, logs all traffic, and tests a device spec live. This is how unsupported keyboards become supported.
- **Demo keyboard**, so you can try everything without hardware.

## Supported keyboards

| Family | How | Keymap | Per-key RGB | Effects |
|---|---|---|---|---|
| QMK + **Vial** | auto-detected; layout read from the firmware | ✓ | ✓ (VialRGB direct mode) | ✓ |
| QMK + **VIA** | auto-detected; load the board's VIA definition JSON | ✓ | – (not in the VIA protocol) | ✓ |
| Vendor firmware | a **device spec** in [`specs/`](specs/) | ✓* | ✓* | – |

\* Depends on what the spec describes. There is no universal vendor protocol, so each model's protocol has to be captured once and written up as a spec. See [Adding a keyboard](docs/ADDING_A_KEYBOARD.md).

## Requirements

- A Chromium-based desktop browser: Chrome, Edge or Opera, version 89 or later. Firefox and Safari don't implement WebHID.
- The page must be served over `https://` or `http://localhost`.
- **Linux:** your user needs read/write access to the keyboard's `hidraw` node. Example udev rule (`/etc/udev/rules.d/70-keyboard-config.rules`):
  ```
  KERNEL=="hidraw*", ATTRS{idVendor}=="feed", ATTRS{idProduct}=="0001", MODE="0660", TAG+="uaccess"
  ```
  Then run `sudo udevadm control --reload && sudo udevadm trigger` and replug the keyboard.
- **Windows/macOS:** no setup needed. Close the vendor's app first, because it may hold the device open exclusively.

## Run locally

It's a static site with no build step and no dependencies.

```sh
python3 -m http.server 8000      # then open http://localhost:8000
```

## Tests

```sh
node --test tests/*.test.js                         # unit tests (LZMA/XZ, templates, layouts, spec driver)
pip install playwright && python -m playwright install chromium
python3 -m http.server 8765 &  python3 tests/e2e.py  # browser test against a mocked Vial keyboard
```

## Deploy (GitHub Pages)

Go to **Settings → Pages → Build and deployment → Deploy from a branch**, then select this branch and the `/ (root)` folder. The repository includes `.nojekyll`, so files are served as-is.

## Architecture

```
index.html, css/style.css   UI shell
js/main.js                  UI: board rendering, selection, keymap & lighting editors, Protocol Lab
js/hid.js                   WebHID channel with a serialised request/response queue
js/keycodes.js              canonical keycode catalogue (HID usage, consumer usage, QMK code)
js/kle.js, js/layouts.js    KLE layout parser (VIA conventions) and built-in ANSI layouts
js/lzma.js                  LZMA/LZMA2/XZ decoder (for Vial's compressed layout)
js/drivers/
  base.js                   driver contract
  via.js                    QMK VIA protocol + Vial + VialRGB
  spec.js, template.js      declarative device-spec driver and packet template engine
  demo.js                   simulated keyboard
specs/                      community device specs (+ TEMPLATE.json)
```

Each driver declares its capabilities, such as keymap, layers, per-key lighting, effects and save. The UI adapts to them. A new keyboard family needs either a JSON spec (most vendor boards) or, for protocols with encryption or unusual checksums, a small JavaScript driver registered in `js/drivers/registry.js`.

## Safety and legal

- The app only sends configuration commands that a driver or spec defines, plus whatever you type into the Protocol Lab. Never replay firmware-update or bootloader traffic: that can brick a keyboard.
- Reverse-engineering a protocol for interoperability is generally permitted (for example, US DMCA §1201(f) and Art. 6 of the EU Software Directive). Don't commit vendor binaries, firmware or copyrighted assets to this repo. This is not legal advice.

## License

MIT. See [LICENSE](LICENSE).
