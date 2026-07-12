# ND960 drilling-program tool — design spec

*2026-07-12. Standalone tool that turns a 2D DXF of a hole pattern into a Heidenhain
ND960 "program" (a manual-CNC sequence of distance-to-go targets), plus a printable
drilling sheet, with serial read/write of programs over RS-232. Protocol facts live in
`ND960-serial-protocol.md`; project background in `ND960-serial-research.md`.*

## Goal & scope

A machinist draws (or exports) a flat plate as a DXF, drops it into this tool, picks which
point on the part becomes DRO zero, and gets an ND960 program: a numbered list of X/Y target
positions the operator reaches by cranking each axis to display-zero. The tool never drives
the machine — the operator does. Diameters group holes by drill; ordering minimises cranking.

**In scope (MVP, core + CLI):** DXF → hole detection → datum → ordering → ND960 Klartext
program → (a) upload/verify over serial, (b) printable drilling sheet.
**Phase 2:** Svelte/Electron GUI mirroring agie-processor (viewer, datum pick, reorder, upload);
**shared tool library** with the user's Fehlmann PICOMAX 55 CNC — map hole diameter → drill/tool
number, interchangeable with the Fehlmann's Heidenhain `TOOL.T` tool table (readable via TNCremo).
The MVP keeps `Hole.dia` first-class (group-by-diameter ordering, Ø-grouped sheet) so this bolts
on without core rework.
**Out of scope:** milling/pocket cycles, tool-radius following, hole-circle canned cycles
(the ND960 has its own; we emit explicit points), lathe units.

## Why standalone fork (not monorepo / not a mode in agie-processor)

agie-processor and this tool share only DXF ingest + viewer + project/emit *patterns*; past
that they diverge completely (EDM contour-chaining/offset/lead-in vs. point drilling). Forking
the small stable surface (DXF parser, geometry helpers, later the viewer) keeps both tools
independent and avoids refactoring the mature, safety-critical EDM app for no present benefit.
Door left open to extract a shared `@jule/dxf` package if they clearly co-evolve. (YAGNI.)

## Architecture (core + CLI)

Pure-TS core with all I/O injected, so `npm test` is green with no hardware/native modules.

```
src/
  dxf/      parse.ts, tessellate.ts, types.ts        # ported from agie-processor
  core/
    holes.ts     Hole = {x,y,dia,id}; detect from CIRCLE (+POINT) entities; dedupe; dia filter
    datum.ts     choose origin | corner(min-x/min-y…) | specific hole; translate holes to frame
    order.ts     nearest-neighbour from datum; optional group-by-diameter (fewer drill changes)
    program.ts   Program/Line model; build from ordered holes; split into ≤MAX_LINES programs
    emit.ts      Klartext text exactly matching the captured format (BEGIN/line/STOP/END)
    sheet.ts     printable drilling sheet (ordered, grouped by Ø) as markdown/plain text
  serial/
    blockwise.ts encodeBlock/decodeDump/bcc — pure; the FE block framing we captured
    transfer.ts  sendProgram (ACK-gated) / receiveProgram — over an injected IO interface
    port.ts      serialport-backed IO (9600 7E2, DTR/RTS asserted); lazy-imported by CLI only
  cli.ts         commands: parse | emit | sheet | read | write | probe
```

### ND960 program format (from hardware capture — authoritative)

Header block `SOH "Z"<n>"A" ETB BCC`; text blocks `STX <klartext> ETB BCC`; end `ETX SUB`.
BCC = XOR of bytes from start-ctrl through terminator. Klartext:
`0 BEGIN PGM <n> MM`; positioning `<line> <absflag> <axis><±value.3dp> R0|R+|R-` (Z omits R);
unused lines `STOP`; `<last> END PGM <n> MM`. Store is a fixed 99-line table (lines 1–99).
Each hole = an X line + a Y line ⇒ ~49 holes per program ⇒ auto-split into numbered programs.

### Serial protocol

- Link: **9600 7E2**, 3-wire ok, DTR/RTS asserted.
- **Read (proven):** DRO streams blocks, receiver ACKs (0x06) each, ends ETX/SUB.
- **Write (confirmed FE, per Heidenhain docs — "each block acknowledged by the remote
  station"):** sender writes a block then **waits for the DRO's ACK**; resend on NAK (0x15);
  honor XON(0x11)/XOFF(0x13); send promptly after the DRO is armed for read-in. The input
  header format is the one still-fuzzy detail — the uploader tries the captured header and
  verifies by reading the program back and diffing. Marked EXPERIMENTAL until a hardware
  round-trip passes; the tool defaults to producing a file + sheet and asks before writing.

## Testing

- `blockwise`: BCC vector; decode the captured fixture (`fixtures/captured-program-1.bin`) to
  the known 100-line program; round-trip encode→decode.
- `emit`: emitted Klartext equals the captured lines byte-for-byte.
- `holes/order/program`: synthetic DXF → expected holes, order, split boundaries.
- `transfer`: fake-DRO IO that ACKs → sender completes; NAK-once → resends; unarmed (position
  text) → aborts cleanly.

## Safety posture (mirrors agie-processor)

Read and file/sheet generation are safe and default. Writing is the only operation that
mutates the DRO; it is gated (explicit `write` command / confirmation), transactional on the
DRO side (partial upload doesn't overwrite the stored program), and always followed by a
read-back verify. Distance-to-go execution is manual; the tool emits, it never moves anything.
