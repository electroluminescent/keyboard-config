# Adding a keyboard

Most "proprietary" keyboard apps do something simple underneath: they send short HID reports to a vendor-defined interface on the keyboard. When you capture those reports once and describe them as packet templates, this app can configure the keyboard from then on.

## 1. Find the configuration interface

1. Open the app, click **Connect keyboard** and choose the keyboard. If no driver recognises it, **Auto-scan** runs automatically (you can also run it from **Protocol Lab → Scan device**). It recommends an interface, a report type, a report ID and the exact length, and **Start a spec from this** creates a draft spec with those values.
2. To check by hand, look for an interface with a **vendor-defined** usage page (`0xFF00`–`0xFFFF`). That's almost always where configuration goes. Note its usage page, usage, report IDs and whether it uses output or feature reports.
3. Note the USB vendor and product IDs shown in the sidebar.

> Browsers block access to the standard keyboard/mouse interfaces (usage page `0x0001`). That isn't a problem, because vendor apps don't configure through them either.

## 2. Capture the vendor app's traffic

Change **one thing at a time** in the vendor app, and record each change separately.

- **Windows:** install [Wireshark](https://www.wireshark.org/) with USBPcap. Capture on the root hub the keyboard is attached to, filter with `usb.idVendor == 0x1234` or `usbhid.data`, then perform a single action.
- **Linux:** run `sudo modprobe usbmon`, then capture `usbmonN` in Wireshark. If the vendor app is Windows-only, run it in a VM with USB passthrough.
- **Electron apps:** many vendor apps are Electron. Extract `resources/app.asar` (`npx asar extract app.asar out/`) and search the JavaScript for `sendFeatureReport`, `write(` or `hid`. The protocol is often readable there directly.

Look at the SET_REPORT / interrupt OUT transfers going to the device.

## 3. Work out the protocol

Diff your captures:

| Experiment | What to look for |
|---|---|
| Set **one** key to red, then green, then blue | Which bytes hold R/G/B, and the byte order (RGB, GRB…) |
| Set two different single keys red | Which byte encodes the LED index, and how indices relate to key positions |
| Set all keys at once | Whether the app sends one packet per LED or a whole frame split into chunks (offset or chunk counter) |
| Remap A → B, then A → C | Key-index byte, keycode byte (usually the HID usage: A = 0x04, B = 0x05) |
| Look at packets before and after the payload | "Begin"/"apply"/"save" commands |
| Last byte changes with content | A checksum: try `{sum8}`, `{xor8}` or `{neg8}` |

## 4. Write a spec

Copy [`specs/TEMPLATE.json`](../specs/TEMPLATE.json) and fill it in.

| Field | Meaning |
|---|---|
| `name` | Shown in the UI |
| `match[]` | `vendorId`, `productId`, optional `usagePage`/`usage` to choose the interface |
| `transport.type` | `"output"` (interrupt OUT / `sendReport`) or `"feature"` (`sendFeatureReport`) |
| `transport.reportId` | Report ID; `0` if the interface doesn't use IDs |
| `transport.length` | Report size in bytes, **excluding** the report ID. Packets are zero-padded to this. It must match the descriptor exactly, or the browser reports "Failed to write the report" (Auto-scan shows the right value) |
| `transport.delayMs` | Pause between packets (some firmwares drop packets sent too fast) |
| `transport.awaitReply` | Wait for an input report (or read back the feature report) after each packet |
| `layout` | `"ansi-104"`, `"ansi-87"`, `"ansi-61"` or `{ "kle": [...] }` with `KeyboardEvent.code` legends (e.g. `"KeyA"`, `"ShiftLeft"`) |
| `keyIndex` / `ledIndex` | `"order"` (index = position in the layout, row by row) or an object `{ "Escape": 0, "F1": 6, ... }` |
| `ledCount` | Number of LEDs in the frame |
| `keymap.begin` / `keymap.end` | Packets sent before and after each key change |
| `keymap.set` | Template with `{layer}`, `{key}`, `{code}` (HID usage) |
| `keymap.setMedia` | Optional template for media keys, with `{consumer}` (HID consumer usage, often `{consumer:le16}`) |
| `lighting.mode` | `"perLed"` (one packet per LED using `set` with `{led} {r} {g} {b}`) or `"frame"` |
| `lighting.frame` | `order` (`"rgb"`, `"grb"`…), `planar` (all R, then all G, then all B), `stride`, `chunkSize`, `packet` with `{chunk} {offset} {chunkLen} {data}` |
| `lighting.persistent` | `true` if the keyboard keeps colours after unplugging |
| `save` | Packets that commit settings to flash |
| `notes` | Strings shown in the sidebar |

### Template syntax

Tokens are separated by spaces:

- `AA` is a literal hex byte.
- `{name}` is a variable (one byte). Use `{name:le16}`, `{name:be16}`, `{name:le32}` or `{name:be32}` for wider fields.
- `{data}` inserts a byte array (frame chunks).
- `{sum8}`, `{xor8}` and `{neg8}` are checksums over all bytes so far. Add `:N` to start at byte N, e.g. `{sum8:1}`.
- `{ledCount}` and `{keyCount}` are available in every packet.

## 5. Test it

Paste the spec into **Protocol Lab → Test a device spec** and click **Connect with this spec**. Every packet appears in the traffic log, so you can compare it byte for byte with your capture.

## 6. Contribute it

1. Save the spec as `specs/<vendor>-<model>.json`.
2. Add the filename to `specs/index.json`.
3. Open a pull request. Include the keyboard's name, firmware version and what you tested.

## Rules

- **Never** include firmware update, bootloader or factory-reset commands.
- Don't commit captures that contain personal data, or any vendor binaries or firmware.
- Protocols that need encryption or a CRC beyond the built-in checksums need a JavaScript driver. Copy `js/drivers/spec.js` as a starting point and register the new driver in `js/drivers/registry.js`.
