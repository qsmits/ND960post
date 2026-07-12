# ND960post drilling GUI — design spec

*2026-07-13. A browser GUI over the existing (working, tested) drilling core: load a DXF, see
the holes and drilling order, pick a datum, and export / upload an ND960 program. Serial upload
(EXT) and read (FE) run in the UI via the Web Serial API. First cut = drilling only; milling
(contours + radius comp) and Electron packaging are deferred.*

## Constraints & decisions
- **Do not modify `../agie-processor`.** Copy the patterns we need (canvas viewer, Svelte-5 runes
  store shape, sidebar+canvas layout) into this project and adapt for holes. agie-processor is a
  read-only reference.
- **Browser-first** (Vite + Svelte 5). Port to Electron later for non-Chromium support/packaging.
- **Serial in the UI via Web Serial API** (Chrome/Edge). Reuses `src/serial/transfer.ts`
  (`sendProgram`/`receiveProgram`) unchanged, through a thin `SerialIO` adapter over Web Serial.
- Reuse `src/core` and `src/dxf` **untouched** — the pure pipeline already works and is tested.

## Architecture
```
index.html, vite.config.ts, svelte.config.js   # browser build (added; vitest keeps working)
src/
  dxf/, core/, serial/transfer.ts, serial/blockwise.ts   # reused as-is
  serial/webserial.ts    # Web Serial API → SerialIO adapter (open 9600 7E2, DTR/RTS, read/write)
  ui/
    main.ts              # mounts App
    App.svelte           # sidebar + canvas + output layout
    Viewer.svelte        # canvas: plate bounds, holes (coloured by Ø), datum marker, order path
    state.svelte.ts      # runes store: dxf doc, options, derived plan (plan() from core/pipeline)
    app.css
```
CLI (`src/cli.ts`) and its serialport driver stay for terminal use; the GUI is an additive layer.

## Data flow
DXF file → `parseDxf` → store holds the doc + option state → derived `plan()` (detect → datum →
order → buildPrograms) → Viewer renders holes/order/datum; output panel shows `programText` +
summary; export downloads `.h`/`.md`; Upload/Read drive `sendProgram`/`receiveProgram` over the
Web Serial `SerialIO`.

## UI
- **Sidebar:** DXF load · detection filters (layers, min/max Ø, include POINTs, dedupe) · datum
  (origin / bbox corner / click-a-hole / X,Y) · ordering (nearest-neighbour, group-by-Ø) · axis
  mode (2 = X,Y; 3 = X,Y,Z with a depth field) · absolute/incremental · program number ·
  export (`.h`, `.md`) · **Connect DRO → Upload (EXT) / Read (FE)** with a guided prompt (set
  import to EXT, arm read-in for program N; waits for XON).
- **Canvas viewer:** plate bounds + holes to scale, coloured by Ø group; datum origin marker;
  numbered drilling-order polyline. Pan (drag), zoom (wheel). Click a hole → set it as datum.
- **Output panel:** emitted Klartext (scroll) + summary (hole count, Ø breakdown, travel mm,
  #programs). Warnings surfaced (skipped DXF entities, >49/33-hole split, no scales, etc.).

## Serial-in-UI flow (Web Serial)
- **Connect:** `navigator.serial.requestPort()` → open `{baudRate:9600, dataBits:7,
  parity:'even', stopBits:2, flowControl:'none'}`; `setSignals({dataTerminalReady:true,
  requestToSend:true})`. Wrap the reader/writer as `SerialIO` (`readByte(timeout)`, `write`).
- **Upload (EXT):** prompt "set DRO import to EXT, arm read-in for program N", then `sendProgram`
  (wait XON → stream plain CRLF → ETX SUB). Show progress from `onEvent`.
- **Read (FE):** prompt "trigger DRO output", then `receiveProgram`; show decoded lines.

## Testing
- Core/pipeline/serial logic is already unit-tested (36 tests) and unchanged.
- Add a small test for the Web Serial `SerialIO` adapter against a fake Web Serial port (byte
  round-trip), reusing the existing fake-DRO patterns.
- GUI verified by `vite build` + loading a sample DXF and exercising the flow in Chrome.

## Deferred (clean follow-ups)
Milling: DXF contours → single-axis moves with R+/R−/R0 side comp (port agie-processor's
`chain/` machinery; the program model + emit already handle the line format). Tool library /
tool-length offsets. Electron packaging + node-serialport driver for non-Chromium browsers.
