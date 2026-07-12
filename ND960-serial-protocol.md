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

## Write path (program INTO the DRO) — DEMONSTRATED, handshake to finalize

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

### Open item (small, specific)

Resolve the block-4 stall. Options, in order: (1) send only real lines + `END` (no STOP
padding), END renumbered to line-after-last; (2) sniff a TNCremo/TNCserver FE upload to the
ND960 for the exact input block sequence (terminators, header, any windowing); (3) targeted
daytime experiments with read-back verify after each. Keep gated; test on a disposable program
number. Everything else (read + program format + ACK-gating) is solved.

## Receiver reference

Working active receiver: session scratchpad `recv_blockwise.py` (reads blocks, verifies BCC,
ACKs each, stops on ETX/SUB). It only ever sends ACK/NAK — it never writes a program.
