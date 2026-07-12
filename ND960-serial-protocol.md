# ND960 serial protocol — reverse-engineered from hardware

*Captured 2026-07-12 from a live 3-axis ND960 over USB-serial (`/dev/cu.usbserial-8330`),
cross-checked against the manual in `resources/28302471.pdf`. Raw captures saved in the
session scratchpad as `pgm_dump.bin` (header only) and `pgm_full.bin` (full program).*

## Link settings (CONFIRMED)

- **9600 baud, 7 data bits, even parity, 2 stop bits (7E2)** — baud set by param P50.
- **3-wire is enough** (TXD/RXD/GND). CTS/DSR/CD stayed low the whole time and both
  the measured-value readout and the full program transfer worked. Hardware handshake
  lines are not required for either direction at least for these operations.
- Port on the DRO is X31 (DB-25). It's a factory option; this unit has it.

## Measured-value output (CONFIRMED)

Send a single **`STX` (0x02, Ctrl-B)**; the DRO replies with one line per axis:

```
X=+    0.000?R<CR><LF>
Y=+    0.000?R<CR><LF>
Z=+    0.000?R<CR><LF>
<LF>
```

Format = axis letter, `=`, sign, space-padded value, **unit char**, `R`/`D` (radius/diameter
mode), CRLF; then one trailing blank line (param P51). Unit char: blank = mm, `"` = inch,
**`?` = measurement error** (seen here because no scales are attached → amplitude alarm).
Works even while the axes are alarmed (values just read 0.000 with `?`).

## Program transfer — Heidenhain blockwise / "FE" protocol (CONFIRMED)

Triggered on the DRO by: `PGM` (enter program mode) → `MOD` → program-output (`PGM UITG. FE`)
→ program number → `ENT`. The DRO then streams the program **block by block, waiting for the
receiver to `ACK` (0x06) after every block**. A passive listener stalls after the first block.

### Block framing

```
<start> <payload …> <term> <BCC>
```

- **start**: `SOH` (0x01) for the header block, `STX` (0x02) for every text (line) block.
- **term**: `ETB` (0x17) ends every block seen so far.
- **BCC** (block check): **XOR of all bytes from `start` through `term`, inclusive.**
  Verified on all 102 blocks. e.g. header `01 5A 31 41 17` → `01^5A^31^41^17 = 3C`.
- After each block the **receiver sends `ACK` (0x06)** (or `NAK` 0x15 to force a resend).
- The transmission ends with **`ETX` (0x03) then `SUB` (0x1A, Ctrl-Z)** — no `EOT` was sent.

### Header block

```
SOH  Z 1 A  ETB BCC        →  hex 01 5A 31 41 17 3C
```

Payload `Z1A`: `Z` fixed tag, middle char = **program number** (`1` here — CONFIRM by
dumping a program saved under a different number), trailing `A` = format/type (unconfirmed).

### Text blocks — one per program line, Klartext

The body is Heidenhain conversational (Klartext) text, lines 0..100:

| Line block payload (after STX) | Meaning |
|---|---|
| `0 BEGIN PGM 1 MM` | program start; number 1; units MM |
| `1  X+10.000 R0` | positioning block: line 1, X abs +10.000, radius-comp R0 |
| `2  Y+20.000 R0` | line 2, Y abs +20.000, R0 |
| `4 STOP` … `98 STOP` | empty line slot (unused lines read as `STOP`) |
| `99  Z+0.000` | Z-axis block: **no R-comp field** (R applies to the X/Y plane only) |
| `100 END PGM 1 MM` | program end |

Observations (some INFERRED, to confirm by capturing more variants):

- Positioning block = `<line#> <flag> <axis><sign><value.3dp> <Rcomp>`. The single column
  before the axis letter is blank for **absolute**; the manual shows `I` there for
  **incremental** (`IY +30`). Confirm by dumping an incremental line.
- `Rcomp` ∈ `R0` / `R+` / `R-` (radius compensation). Only present on X/Y blocks; Z blocks omit it.
- Values are millimetres with **3 decimal places**, explicit sign, no leading-zero padding.
- The program store is a **fixed 99-line table** (lines 1–99) bracketed by `0 BEGIN` and
  `100 END`; unused lines serialize as `STOP`. When we generate a program we likely emit
  BEGIN + our lines + STOP padding + END — confirm whether the DRO auto-pads a short upload.

## ✅ WRITE PATH SOLVED (2026-07-13) — EXT mode, plain text + XON/XOFF + ETX SUB

**Confirmed committing a program to the DRO on hardware.** The trick: use **EXT** mode, not FE.
FE is the blockwise protocol (SOH/STX/ETB/BCC + Z<n>E request) that we fought for ages and that
the DRO's small buffer chokes on. EXT is "standard data format" = **plain text with XON/XOFF
software flow control**. Recipe:

1. On the DRO: set the import/transfer protocol to **EXT** (not FE); arm read-in (`INGAVE AKTIEF`).
2. The DRO sends **XON (0x11)** when armed = "ready, send data." (It sends this at the moment of
   arming — you must be listening; start the sender before/as you arm.)
3. Stream the program as **plain ASCII CRLF Klartext** — the FULL 99-line table, exactly:
   ```
   0 BEGIN PGM <n> MM\r\n
   1  X+12.345 R0\r\n
   2  Y+67.890 R0\r\n
   3 STOP\r\n
   … (lines 3..99 = STOP for empty slots)
   99 STOP\r\n            (or a real line)
   100 END PGM <n> MM\r\n
   ```
   Honor flow control: on **XOFF (0x13)** pause, on **XON (0x11)** resume. (In practice the DRO
   kept up at 9600 without XOFF, but honor it — the small buffer is why FE choked.)
4. Send the end marker **ETX SUB (0x03 0x1A)** → the DRO commits, leaves `INGAVE AKTIEF`, program
   loaded. Without this end marker the DRO waits indefinitely (accepts the data but never commits).

No blockwise framing, no BCC, no per-block ACK.

**Confirmed end-to-end by the tool itself** (`nd960post write`, serialport driver): uploaded a
3-hole drilling program generated from a DXF; the DRO committed all 6 lines. Two gotchas learned:

- **Program number must MATCH on both ends.** The `BEGIN/END PGM <n>` number the PC sends must
  equal the program number you select when arming read-in on the DRO (the DRO's "PGM NUMMER"
  prompt, default 0). Any number is fine — they just have to match; a mismatch → instant
  `FORMAATFOUT`. The tool defaults uploads to program 0 (the DRO's default); use `--start-number`
  to pick another and arm the DRO with the same one.
- **A `FORMAATFOUT` wedges the DRO's serial interface** — it stops sending XON on re-arm until a
  **power cycle**. So after any failed upload, power-cycle the DRO before retrying.
- **Timing:** send `ETX SUB` ~1.5 s after the last line (an immediate terminator → `FORMAATFOUT`);
  the DRO needs a moment to finish ingesting. The tool waits `termDelayMs` (default 1500).

Working scripts: `send_ext_xon.py` + `send_endmarker.py` (scratchpad). Tool: `src/serial/
transfer.ts sendProgram`. READ path stays blockwise/FE (unchanged, confirmed).

### (historical) The long road here — earlier failed attempts, for context

Confirmed facts:
- DRO read-in handshake: armed (`INGAVE AKTIEF`) → DRO sends request `SOH "Z<n>E" ETB BCC`
  (E=input; A=output; middle=program number). It expects an immediate response.
- Best result (uploader = lines-as-blocks, NO `Z<n>A` header, SOH first line + STX rest, ETB+BCC,
  ACK-gated): the DRO cleanly **ACKs `0 BEGIN PGM n MM` + both data lines** (`X+12.345`,
  `Y+67.890`), then **NAKs the 4th block and aborts** (drops to position display) — regardless of
  whether block 4 is `STOP` or `END`. A hard, consistent ~3-block wall.
- The `Z<n>A` header, if sent, is stored as a literal program STEP (garbage) — do NOT send it.
- Plain-text body (no per-line framing): ignored between blocks, or `FORMAATFOUT` with a terminator.
- `ETX SUB` does act as an end-of-transmission trigger (the DRO evaluates/commits on it), but a
  partial/aborted transfer commits garbage (first block as STEP 1).
- KEY (user's insight): **TNCserver just streamed the raw `.H` file text** (what we staged), no
  special framing — the proxy confirmed it — and it **also failed to commit**. So the vendor tool
  is NOT a working reference; we effectively already tested its behaviour.

Conclusion: the ND960 read-in is quirky/fragile and cannot be cracked by black-box trial from a
PC — even Heidenhain's TNCserver didn't complete a load in these tests. To finish someday, get a
**logic-analyzer capture of a genuinely-working load** (from an FE 401 floppy unit, or an older
TNCremoNT build that properly drives the ND960's "Data I/O"), and copy that byte+timing exactly.
Meanwhile the tool ships with READ + program-generation + drilling sheet (all solid); native
upload is a documented known limitation. Wine harness + capture proxy remain in the scratchpad.

## (historical) WRITE PATH — earlier partial capture notes below

Setup: Heidenhain TNCserver (protocol "Data I/O", device auto-detected "ND 960") runs under Wine;
Wine COM1 → a PTY held by a MITM proxy that relays to the real DRO port and logs both directions.

Confirmed headers: the DRO (armed for read-in, `INGAVE AKTIEF`) sends request `SOH "Z<n>E" ETB BCC`
(**E = input**); the DRO's own program dump starts `SOH "Z<n>A" ETB BCC` (**A = output**);
middle char = program number.

⚠️ CAUTION — NOT yet a confirmed working upload. TNCserver transmitted the following **plain
CRLF Klartext** to the DRO, but the **DRO did NOT commit it** (stayed on `INGAVE AKTIEF`, no
values stored). So either TNCserver wasn't properly in SEND mode (its "File to send" was empty
and it showed "Receiving data… Stopped"), or a terminator/handshake is missing, or plain text is
insufficient. Do NOT treat the plain-text form below as the answer until a transfer the DRO
actually commits is captured.

```
0 BEGIN PGM <n> MM\r\n
1  X+12.345 R0\r\n
2  Y+67.890 R0\r\n
3 END PGM <n> MM\r\n
```

Handshake: the DRO (armed for read-in, `INGAVE AKTIEF`) initiates by sending its block-framed
request `SOH "Z<n>E" ETB <BCC>` (trailing **E = input/receive**, vs **A = output/send** on the
DRO's own program dumps; middle char = program number). The server (PC) then just streams the
plain-text program. That's the whole protocol.

Why our earlier uploads failed: we sent the OUTPUT blockwise framing (`SOH Z1A ...` + STX blocks
+ BCC), so the DRO stored the literal `Z1A` as a program step and choked on the control chars /
checksums. The correct uploader sends **only** the CRLF Klartext lines our tool already generates
(`programLineStrings`), raw. **The ND960 has a single program store** — the number is just a
label in the BEGIN/END lines, not a slot; a read-in replaces the stored program.

### Next: capture a CONFIRMED successful upload
The above plain-text send did NOT commit on the DRO — do not rewrite the uploader on it yet.
Get TNCserver into a proper SEND (select "File to send", DRO armed for read-in, click Send) and
verify the DRO leaves `INGAVE AKTIEF` and shows the values; capture THAT exchange (including any
terminator/handshake around the body). Only then rewrite `sendProgram`. The blockwise codec
(`blockwise.ts`) stays for the READ path regardless (read IS blockwise, confirmed).

## Write path (program INTO the DRO) — superseded by the section above

Arm the DRO to receive: `PGM` → `MOD` → program **input/read-in** (`PGM ING. FE`) → program
number → `ENT` → "reading active". Then the PC sends the identical block framing; the **DRO
(as receiver) ACKs each block** (0x06) and NAKs (0x15) a bad one.

Confirmed on hardware (2026-07-12): with the DRO armed, it accepted the header block, the
`0 BEGIN PGM 1 MM` block, and two modified positioning lines (`X+12.345`, `Y+67.890`) — each
returned ACK (the header did one NAK-then-resend first). The stream then stalled with no
ACK/NAK, whose signature is **software flow control**: the DRO sends **XOFF (DC3, 0x13)** to
pause the sender while it commits to memory, then **XON (DC1, 0x11)** to resume. A sender that
keeps transmitting through XOFF gets no further ACKs. The sender must therefore: send block →
on XOFF, pause until XON → wait for ACK (resend on NAK).

**Transactional / safe:** after every aborted attempt the stored program was unchanged
(verified on the panel — the fields kept their hand-entered values). A partial read-in does
NOT overwrite the existing program; the DRO only commits a fully-received program. So no
complete committed upload has been achieved yet, but partial transfers are non-destructive.

Also observed: if the DRO is NOT armed for read-in, our text-block `STX` (0x02) start byte is
interpreted as a Ctrl-B measured-value request, so the DRO replies with position lines — a
reliable "not armed" tell.

### ACK-gating is confirmed correct (Heidenhain FE docs + hardware)

TNCremo v3.0 help states the FE protocol transfers "program lines in individual blocks with a
checksum; **each block is acknowledged by the remote station**." So on WRITE the sender must
send one block and **wait for the DRO's ACK (0x06)** before the next; NAK (0x15) → resend.
Streaming (no ACK wait) desyncs the receiver and yields a malformed program — that was the
cause of every earlier "Datafout on navigation," NOT a wrong line format.

Best hardware run (`send_ackgated.py`, program 1, DRO armed) — clean and reproducible:
```
-> header Z1A        <- NAK   (then resend)
-> header Z1A        <- ACK
-> 0 BEGIN PGM 1 MM   <- ACK
-> 1  X+12.345 R0     <- ACK
-> 2  Y+67.890 R0     <- ACK
-> 3  Y+0.000 R0      <- (silence — deterministic stall at this 5th block)
```
So ACK-gating works through header + BEGIN + both real lines, then **deterministically stalls
at block 4** (same spot as the very first attempt days earlier). Leading hypothesis: the DRO
does NOT want the accidental extra line / the 95 `STOP` padding blocks — on INPUT you likely
send only the real lines + `END`, and the DRO pads internally. A minimal-program test
(header + BEGIN + 2 lines + END) into program 0 was inconclusive (header got silence — arming
timing / program-0 may be special). Transfers are transactional: no aborted attempt ever
changed the stored program.

### Open item: write stalls non-deterministically (timing/flow-control)

Further ACK-gated tests (2026-07-13) show the stall point is **not fixed by content**: the full
dump stalled at block 4, a minimal program (BEGIN + 2 lines + END, program 1, sent fast) stalled
at block 2 — identical early bytes, different stall point. And a 250 ms post-ACK pacing delay made
it *worse*: the DRO dropped out of read-in right after the header (answered `X=`). So:

- The DRO ACKs the header (always NAK-then-resend-then-ACK) and a **variable** number of body
  blocks, then goes **silent** (no ACK/NAK/XOFF) and ignores resends.
- Sending too slow (≥250 ms gap) drops it out of read-in entirely.

This is a fussy inter-block **timing / flow-control** detail, not a framing/content error, and it
is not converging under black-box probing.

### What the TNCremo binary tells us (static analysis, 2026-07-13)

The FE/LSV-2 protocol engine is the ActiveX control **`lsv2ctl3.ocx`** (MFC, 32-bit x86).
Extracted from `TNCremo.msi` with `msitools` (`msiextract`) — it is NOT in `Data1.cab`; it
installs to `…/Common/Heidenhain Shared/`. Its KERNEL32 imports show the FE engine drives the
port with the **full comm flow-control API**:

- `CreateFileA`, `SetCommState` (DCB), `SetupComm`, `SetCommTimeouts`/`GetCommTimeouts`
- `EscapeCommFunction` (DTR/RTS/XON/XOFF control), `GetCommModemStatus` (reads **CTS/DSR**)
- `SetCommMask` + `WaitCommEvent` + `CreateEventA`/`SetEvent` → **overlapped, event-driven** I/O
- `PurgeComm`, `ClearCommError`, `WriteFile`, `ReadFile`

So Heidenhain's uploader does real flow control and modem-line handshaking. Our uploader is
naive (polled `readByte`, fixed timeouts, ignores CTS/DSR, no overlapped events) — the likely
root cause of the non-deterministic stalls. The exact port configuration WAS extracted by disassembling the OCX with `objdump -d`
(the comm-setup routine at `0x18021500–0x180218a2`):

- **Open:** `CreateFileA(GENERIC_READ|WRITE, share=0, OPEN_EXISTING, FILE_FLAG_OVERLAPPED)` —
  the engine uses **overlapped (async) I/O**.
- **Buffers:** `SetupComm(8184, 8184)`.
- **DCB flags:** `fBinary=1`; **clears `fOutxCtsFlow`, `fOutxDsrFlow`, and `fOutX`** — i.e.
  **no CTS/DSR hardware flow control and no OS-level XON/XOFF**. (Framing baud/7E2 set from a
  table loop.)
- **Modem lines:** `EscapeCommFunction(SETDTR=5)` then `(SETRTS=3)` — DTR and RTS asserted high.
- **Timeouts:** `SetCommTimeouts{ReadInterval=0, ReadMult=0, ReadConst=500ms, WriteMult=0,
  WriteConst=1000ms}` (one branch uses 200ms read const).
- The send/receive loop (jump-table state machine at `0x18005c90`, dispatch `0x1800630c`,
  indexed by the received control char 0x00–0x17) **handles DC1/XON and DC3/XOFF and ACK/NAK in
  software** — matching the block/ACK protocol we reverse-engineered.

**Conclusion: our uploader (`src/serial/transfer.ts` + `port.ts`) is already architecturally
correct** — DTR/RTS high, no OS flow control, software ACK/NAK + XON/XOFF. The only differences
are low-level I/O style (overlapped/event-driven vs our polled reads) and exact inter-block
timing, neither confidently fixable without a live hardware test. A one-shot minimal upload
(2026-07-13, robust header retry + 50 ms pacing) got **total header silence** across 6 retries —
the DRO didn't respond, i.e. the initiation is not reliably reproducible black-box.

**To finish (needs the DRO):** either (a) a live iteration session tuning header-init + pacing
with read-back verify, or (b) a Wine capture of TNCserver's FE upload for exact timing, or
(c) deeper decode of the send routine (WriteFile sites at 0x18016b44 / 0x180181b7 / 0x1801f4ed).
Everything else (read, program format, BCC, ACK-gating shape, port config) is solid. `dis.txt`
(full objdump) and the OCX are saved in the scratchpad.

## ⚠️ Intermittent receive link (2026-07-13) — fix before more upload work

A Ctrl-B receive-reliability loop (`probe_loop.py`, 20× STX in normal mode) went **0/20**
one moment and **worked cleanly minutes earlier** (and during a `send_retry` run). The
DRO→PC (receive) direction is **intermittent** — a marginal cable/connector/adapter contact,
most likely on the DRO's TXD pin. This contaminated all of today's upload debugging: a "silent"
block could mean the DRO rejected it OR that we never received its ACK/NAK. **Do not trust any
upload result until `probe_loop.py` reports 20/20.** Fix: reseat/replace the serial cable,
screw the connectors down, try a different USB-serial adapter, check the DRO's TXD pin.

### What was learned while the link WAS up (still useful once it's solid)

- `KONTROLESOMFOUT` = **checksum error**: the DRO validates our BCC on input. Streaming
  (no ACK gate) makes blocks run together → constant checksum errors + a flood of NAK (0x15)
  with periodic ESC (0x1B). **ACK-gating is mandatory.**
- With ACK-gating over a good link: the DRO reliably ACKs the header (after a priming
  NAK→resend), `BEGIN`, and ~2 content lines, then **chokes at ~block 4** — either a NAK+abort
  (drops to normal mode) or goes silent while staying in read-in. Consistent choke point ⇒
  likely a **small DRO receive buffer** (~3–4 short blocks) that goes busy writing to memory;
  aggressive resends during that busy window disrupt it.
- Header initiation is itself flaky (sometimes NAK→ACK, sometimes silent) — but that flakiness
  is now suspect too, given the intermittent link.

### Input header is WRONG (2026-07-13): `Z1A` stored as a program STEP

With a solid link and fresh DRO, uploads still choke ~3–4 blocks in, and the DRO screen shows
**`Z1A` stored at STEP 1** (then `DATAFOUT` on navigation). So on INPUT the DRO files our
`SOH Z1A` block's payload into the program as a step — it does NOT consume it as the
transmission header the way it emits it on OUTPUT. Our input framing (the header) is wrong, and
that garbage step is what invalidates the program. Sending NO header, though, makes the DRO
ignore everything (stays `INGAVE AKTIEF`). So input needs a *different* start than the output
`Z1A` header — unknown exactly what. This can't be reliably reverse-engineered by trial (each
attempt corrupts the non-volatile program + wedges the interface). **Definitive fix: capture a
known-good FE upload** (TNCserver via Wine) and copy the exact input framing. Note: leftover
`Z1A` junk in a program survives power-cycle; clear via PGM "programma wissen".

### Plan once the link is solid (20/20 on probe_loop.py)

Aggressive header sync (resend until ACK) + **patient content** (send once, long wait for a
late ACK, resend only on explicit NAK, never blindly during a busy window) — this is
`send_patient2.py`. If block 4 ACKs after a long quiet wait, the small-buffer theory holds and
the tool's uploader should pace by waiting for late ACKs rather than resending.

## Receiver reference

Working active receiver: session scratchpad `recv_blockwise.py` (reads blocks, verifies BCC,
ACKs each, stops on ETX/SUB). It only ever sends ACK/NAK — it never writes a program.
