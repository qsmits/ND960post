# ND960post

Turn a 2D **DXF** hole pattern into a **Heidenhain ND960** drilling "program" — a
manual-CNC sequence of distance-to-go targets — plus a printable drilling sheet,
with RS-232 read/write of programs.

You draw (or export) a flat plate as a DXF, drop it in, pick which point becomes
DRO zero, and get a numbered ND960 program: crank each axis to display-zero to
reach each hole. The tool **emits and transfers**; it never moves the machine.

> **Status:** early. The **read** path (pulling a program off the DRO) and the
> **program format** are fully reverse-engineered and verified against a real
> 3-axis ND960. The **write/upload** path is a **known limitation, not currently
> working**: the DRO's read-in handshake is understood (it requests `SOH Z<n>E`),
> and a lines-as-blocks reply gets `BEGIN` + data lines ACKed, but the transfer
> reliably aborts a few blocks in and never commits — and Heidenhain's own
> TNCserver didn't complete a load either. Cracking it needs a logic-analyzer
> capture of a genuinely-working transfer (FE 401 floppy unit / older TNCremoNT).
> See [`ND960-serial-protocol.md`](ND960-serial-protocol.md) for the full findings.
> Use the tool for DXF → program files + drilling sheet + reading programs off the
> DRO; key programs in by hand for now.

A sibling of [agie-processor](../agie-processor); it reuses that project's DXF
parser and conventions but targets manual-mill drilling rather than wire EDM.

## What it does

- Parses a DXF (LINE / ARC / CIRCLE / LWPOLYLINE / POLYLINE / SPLINE / ELLIPSE /
  INSERT / POINT) with unit scaling, and extracts **holes** from circles (center +
  diameter). Concentric counterbore/countersink circles collapse to one hole.
- Picks a **datum** (DXF origin, a bounding-box corner, an explicit point, or a
  specific hole) — the point you'll set to zero on the part.
- **Orders** holes to reduce hand-cranking (nearest-neighbour), optionally in
  **diameter groups** so you change drills as little as possible.
- Emits an **ND960 program** in the exact Klartext + FE-blockwise format captured
  from hardware; long patterns auto-split into consecutively-numbered programs
  (the store holds 99 lines ≈ 49 holes).
- Produces a **printable drilling sheet** (drills by Ø, then holes in order) as a
  fallback and cross-check.
- Talks to the DRO over serial: `probe` (link check), `read` (pull a program),
  `write` (upload, experimental).

## Install

```bash
npm install
```

Requires Node.js 20+ (tested on 22). Serial features use `serialport`.

## CLI

Run via `npm run cli -- <command>` or `npx tsx src/cli.ts <command>`.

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
nd960post write plate.dxf --port /dev/cu.usbserial-XXXX --yes   # EXPERIMENTAL upload
```

Pipeline options (shared by `emit`/`sheet`/`write`): `--layers a,b`, `--min-dia`,
`--max-dia`, `--points [--point-dia]`, `--datum <origin|bottom-left|bottom-right|
top-left|top-right|center|hole:<id>|x,y>`, `--group`, `--incremental`,
`--start-number`, `--pad`.

## Serial / protocol

- Link: **9600 baud, 7 data bits, even parity, 2 stop bits (7E2)**, 3-wire is
  enough; DTR/RTS asserted.
- Program transfer is Heidenhain's **FE blockwise** protocol: each line is a block
  (`STX … ETB` + XOR block-check) acknowledged by the receiver; a header block
  `SOH Z<n>A` starts it and `ETX SUB` ends it.
- Reading is proven. Writing is ACK-gated and honours XON/XOFF but is
  experimental pending the input-framing detail — see `ND960-serial-protocol.md`
  and `ND960-serial-research.md`.

## Layout

```
src/
  dxf/        DXF parser (ported from agie-processor) + types + tessellation
  core/       holes · datum · order · program · emit · sheet · pipeline
  serial/     blockwise (FE codec) · transfer (send/receive) · port (serialport)
  cli.ts      command-line interface
tests/        vitest suites (pure logic + fake-IO transfer, anchored on a real capture)
fixtures/     captured-program-1.bin — a real ND960 program dump
docs/         design spec
```

## Develop

```bash
npm test           # vitest
npm run typecheck  # tsc --noEmit
npm run verify     # tests + typecheck
```

## Roadmap

- Finish the write handshake (sniff a TNCremo FE upload to confirm input framing),
  then round-trip verify (upload → read back → diff).
- Svelte/Electron GUI (viewer, datum picking, drag-reorder, upload) mirroring
  agie-processor.
- **Shared tool library** with the Fehlmann PICOMAX 55 CNC — map hole diameter →
  drill/tool number, interchangeable with the Fehlmann's Heidenhain `TOOL.T`.
