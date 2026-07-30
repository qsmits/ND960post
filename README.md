# ND960post

Turn a 2D **DXF** into a **Heidenhain ND960** manual-CNC "program" — a numbered
sequence of distance-to-go targets you crank each axis to zero to reach — plus a
printable operator sheet, with RS-232 / Web Serial read/write. Two jobs:
**drilling** hole patterns and **milling** rectilinear pockets.

You draw (or export) a flat plate as a DXF, drop it in, pick the point that
becomes DRO zero, and get a numbered ND960 program. The tool **emits and
transfers**; it never moves the machine.

> **Status:** working against a real 3-axis ND960, both serial directions
> verified. **Reading** a program off the DRO uses the FE blockwise protocol.
> **Writing** works via **EXT mode**: set the DRO's import protocol to `EXT`, arm
> read-in, and the tool streams the program as plain CRLF Klartext with XON/XOFF
> flow control, closed by an `ETX SUB` marker. (FE mode's blockwise handshake
> chokes the DRO's small buffer — EXT is the working path.) Upload is confirmed
> from the **browser** (Web Serial, Chrome) on hardware. See
> [`ND960-serial-protocol.md`](ND960-serial-protocol.md) for the full protocol.

A sibling of [agie-processor](../agie-processor); it reuses that project's DXF
parser and conventions but targets a manual mill rather than wire EDM.

## What it does

**Drilling** — from circles in the DXF:

- Parses a DXF (LINE / ARC / CIRCLE / LWPOLYLINE / POLYLINE / SPLINE / ELLIPSE /
  INSERT / POINT) with unit scaling, and extracts **holes** from circles (center +
  diameter). Concentric counterbore/countersink circles collapse to one hole.
- Picks a **datum** — DXF origin, a bounding-box corner, an explicit point, or a
  specific hole — the point you'll set to zero on the part.
- **Orders** holes to reduce hand-cranking (nearest-neighbour), optionally in
  **diameter groups** so you change drills as little as possible.
- Emits an **ND960 program** in the exact Klartext format captured from hardware;
  long patterns auto-split into consecutively-numbered programs (the store holds
  99 lines).
- Produces a **printable drilling sheet** (drills by Ø, then holes in order).

**Milling** — from closed contours in the DXF:

- Detects **closed rectilinear contours** (closed polylines, or loops assembled
  from LINE segments) and lets you pick one or more **pockets** to mill.
- The ND960 table only does **single-axis** moves (no arc / simultaneous-axis
  interpolation), so each axis-parallel edge becomes one face target on the
  perpendicular axis, tagged with radius comp **R+/R−/R0** derived from the true
  geometry. Set the tool radius on the DRO. Bulged (arc) edges are drawn but
  skipped in the program with a warning — this is square-pocket work.
- Optional **Z plunge / retract** wraps each pocket (e.g. drill first, then mill
  out through the drilled hole).
- Datum by **two-line intersection** — pick two edges and zero at where they'd
  meet, an easy corner to probe on the machine.
- Rows land in an **editable table** you can tweak, reorder, or add to by hand.

> Radius comp direction (R+ vs R−) is derived from geometry but **verify it with a
> test cut** before running a real part — the sign convention lives in one place
> (`compFor` in `src/core/milling.ts`) and is a one-line flip if your machine runs
> it the other way.

## Browser GUI

The main interface. A local Svelte app: load a DXF, see it, pick the datum, build
the program, and upload straight to the DRO over Web Serial (Chrome/Edge).

```bash
npm install
npm run dev          # → http://localhost:5173
```

- **Drill / Mill** toggle switches between the two jobs.
- Pan (drag), zoom (scroll), fit-to-view. Click a hole (drill) or a contour
  (mill) to work with it; click two edges for a probe-corner datum.
- **Upload** streams the program to the DRO — set its import protocol to `EXT`,
  arm read-in, then upload. No `serialport`/native build needed; the browser's
  Web Serial API talks to the USB-serial adapter directly.

## CLI

Run via `npm run cli -- <command>` or `npx tsx src/cli.ts <command>`. The CLI
covers drilling (milling lives in the GUI).

```bash
# Inspect what the tool sees
nd960post parse plate.dxf --max-dia 50

# Build ND960 program text (drop the outline, zero at the bottom-left corner,
# group drilling by diameter)
nd960post emit plate.dxf --max-dia 50 --datum bottom-left --group

# Write program file(s) + a drilling sheet to a folder
nd960post emit plate.dxf --max-dia 50 --out ./out

# Just the drilling sheet
nd960post sheet plate.dxf --max-dia 50 --datum bottom-left

# Decode a captured raw dump (e.g. fixtures/captured-program-1.bin)
nd960post decode fixtures/captured-program-1.bin

# --- serial (needs the DRO on 9600 7E2 at the given port) ---
nd960post probe --port /dev/cu.usbserial-XXXX          # send Ctrl-B, print position
nd960post read  --port /dev/cu.usbserial-XXXX          # arm PGM→MOD→output, then run
nd960post write plate.dxf --port /dev/cu.usbserial-XXXX --yes   # upload over EXT mode
```

Pipeline options (shared by `emit`/`sheet`/`write`): `--layers a,b`, `--min-dia`,
`--max-dia`, `--points [--point-dia]`, `--datum <origin|bottom-left|bottom-right|
top-left|top-right|center|hole:<id>|x,y>`, `--group`, `--incremental`,
`--start-number`, `--pad`.

## Install / requirements

Node.js 20+ (tested on 22). `npm install` pulls both paths' deps. The **CLI**
serial commands use the native `serialport` package; the **browser GUI** uses the
Web Serial API instead (no native build, Chrome/Edge only).

## Serial / protocol

- Link: **9600 baud, 7 data bits, even parity, 2 stop bits (7E2)**, 3-wire is
  enough; DTR/RTS asserted.
- **Reading** a program (DRO → tool) uses Heidenhain's **FE blockwise** protocol:
  each line is a block (`STX … ETB` + XOR block-check) acknowledged by the
  receiver, framed by a `SOH Z<n>A` header and an `ETX SUB` end.
- **Writing** a program (tool → DRO) uses **EXT mode**: plain CRLF Klartext with
  XON/XOFF software flow control, closed by `ETX SUB`. The DRO's import protocol
  must be `EXT` and it must be armed for read-in (INGAVE AKTIEF). Both directions
  are verified on hardware — see `ND960-serial-protocol.md` and
  `ND960-serial-research.md`.

## Layout

```
src/
  dxf/        DXF parser (ported from agie-processor) + types + tessellation
  core/       holes · datum · order · program · emit · sheet · pipeline ·
              milling · geometry
  serial/     blockwise (FE read codec) · transfer (EXT write / FE read) ·
              port (serialport) · webserial (browser Web Serial)
  ui/         Svelte GUI — App · Viewer · reactive store (state.svelte.ts)
  cli.ts      command-line interface
index.html    GUI entry (Vite)
tests/        vitest suites (pure logic + fake-IO transfer, anchored on a real capture)
fixtures/     captured-program-1.bin — a real ND960 program dump
docs/         design specs + plans
```

## Develop

```bash
npm test           # vitest
npm run typecheck  # tsc --noEmit (CLI/core)
npm run check:web  # svelte-check (GUI)
npm run verify     # tests + typecheck
npm run build:web  # production GUI bundle → dist/
```

## Roadmap

- Round-trip verify writing (upload → read back → diff).
- Milling: confirm the R+/R− sign with a verification cut on the DRO.
- Pierce-hole hand-off from **agie-processor**: export a pierce-point DXF that
  ND960post loads and drills (EDM start holes). (Done on the agie-processor side.)
- **Shared tool library** with the Fehlmann PICOMAX 55 CNC — map hole diameter →
  drill/tool number, interchangeable with the Fehlmann's Heidenhain `TOOL.T`.
- Package the GUI (Electron / installable) for shop-floor use.

## License

MIT — see [`LICENSE`](LICENSE).
