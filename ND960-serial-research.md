# Heidenhain ND960 — serial "programming" research

*Compiled 2026-07-12 from the Dutch manual in `resources/28302471.pdf` plus web research
(official Heidenhain manuals + forum threads), with claims verified against primary sources.*

## Bottom line

The ND960 natively supports the "manual CNC" workflow: a **PGM mode with up to 99
positioning steps** executed as distance-to-go (crank each axis to zero), and those
programs **can be downloaded into the DRO over RS-232 from a PC**. No firmware hacks
needed — this is a documented feature. The remaining unknown is the exact on-wire
program format, which is easiest to learn empirically by capturing a program *output*
from the DRO.

## Sources

- **User's manual (Dutch)**: `resources/28302471.pdf` — Gebruikershandboek ND 920 / ND 960 / NDF 960.
- **User's manual (English)**: ID 283 024-26, Nov 1995 —
  https://content.heidenhain.de/doku/oma_nd_pt/pdf_files/ND900/ND960/en/28302426.pdf
- **POSITIP 855 manual** (programmable sibling, same X31/framing/P50 conventions, better
  transfer documentation): https://product.heidenhain.de/JPBC/image/HWP.EN/hlr-system/283683_00_a_02.pdf
- **POSITIP 850 manual**: content.heidenhain.de `.../PT800/PT850/PT850Fraesen/en/24914724.pdf`
- Heidenhain data-interfaces service manuals (ID 599456-02 etc.) for the house FE/blockwise
  protocol conventions. Note: these cover TNC controls and ND2xx/PT8xx, **not** ND900 —
  family conventions only.

## Serial interface (X31, option — check the rear panel!)

- DB-25 female. Pin 1 chassis GND, 2 TXD, 3 RXD, 4 RTS, 5 CTS, 6 DSR, 7 signal GND,
  20 DTR; all others unassigned. Full-handshake or simplified 3-wire cabling (loop the
  handshake lines on the DRO side if needed — the unit raises `DSR-SIGN. ONTBR.` when DSR
  is absent).
- Framing **fixed at 7 data bits, even parity, 2 stop bits (7E2)**. Only baud is settable:
  parameter **P50** = 110/150/300/600/1200/2400/4800/9600/19200/38400 (default 9600).
- Related units in the family use DC1/DC3 (XON/XOFF) software handshake for transfers.

## What the DRO accepts over serial

- **STX (Ctrl-B, 0x02)** → outputs latched measured values of all axes on TXD.
  Same trigger also available via HOLD POS key, KT edge finder, and X41 contact
  (pin 9) / pulse (pin 8) inputs. Repeated polling works (family-wide convention,
  confirmed on ND281B/ND287 in forum threads).
- **Program read-in**: PGM → MOD → select FE mode → the DRO waits to receive a numbered
  program. Transfer is **initiated from the front panel** (same on POSITIP 850/855), so
  the PC can't push unattended — you arm the DRO first, then send.
- **No ESC key-simulation commands.** The `<ESC>Txxxx`-style remote-key/query/lock
  commands exist on the later ND280/ND287 (documented there in full) but appear nowhere
  in ND900-series documentation. Datums/presets/tool data can't be written directly over
  serial either — the program download is the only documented write path.
- Remote zeroing exists but is **hardware, not serial**: X41 pins 2/3/4 to 0 V ≥100 ms
  zeroes X/Y/Z (not available while in distance-to-go mode).

## Measured-value output format

One line per axis: `X=+5854.2504 R<CR><LF>` — axis letter (P49.1–.3, ASCII code,
default X/Y/Z), `=` (or `:` for probing output, prefixed `PR`/`CL` lines), sign, 2–7
integer digits, decimal point, 1–6 decimals, unit char (blank=mm, `"`=inch, `?`=error),
`R`/`D` for radius/diameter. P51 = number of blank lines appended; P97 = extra marker
character for externally triggered outputs. Manual gives timing: latch ≤0.5 ms, output
starts ≤30 ms, duration tD = (176·axes + 11·blank lines)/baud.

## The PGM program feature

- Up to **99 lines**, non-volatile. Each line: axis + nominal position, **absolute or
  incremental**, radius compensation **R+/R–/R0**. Executed in distance-to-go; start
  from any line via GOTO. Delete line / insert blank line / delete program supported.
- Separate canned functions (outside PGM): hole circle / circle segment, hole rows
  (up to 999 rows). *These are dialog features — no evidence they can be embedded in a
  stored program on the ND960 (unlike the PT855, which has real cycles in programs).*
- Program transfer (PGM → MOD): output to printer (**EXT** setting) or to FE 401 floppy
  unit / PC (**FE** setting), by program number. Output can be re-read back in.
  Heidenhain shipped PC software for this (TNC.EXE era, ancestor of TNCremo).

## FE transfer protocol (family conventions — to verify on hardware)

Heidenhain's house "blockwise transfer" used by FE 401/TNC.EXE:
- Control chars: SOH/ETB header blocks, STX/ETX around program, EOT to end;
  each block carries a **BCC** (longitudinal parity); receiver answers **ACK/NAK**,
  3 retries per block; DC3 pause. FE convention elsewhere is 7 data bits, even parity
  (1 stop bit on TNCs; the ND960 port is fixed 7E2 — expect 7E2 to just work).
- PT850 note: FE mode fixed at 9600 baud there; the ND960 manual doesn't say — assume
  P50 applies until proven otherwise.
- **TNCremo/TNCserver** still speak FE1/FE2 blockwise modes and Heidenhain states
  TNCserver works with "many HEIDENHAIN position displays" — worth trying before
  writing our own. A Python implementation is small (~100 lines) if not.
- The exact ASCII body of an ND960 program (how `1 Y +20 R+` is encoded) is
  **undocumented** — capture it by outputting a hand-entered program.

## X41 EXT connector (option) — automation hooks

- 8 opto-isolated 24 V switching **outputs** (pins 14–21) that switch on configurable
  windows around display zero (P60 axis assignment, P61 window size, symmetric about 0)
  — usable as "in position" signals. Supply 24 V on pins 23–25; ≤100 mA per output.
- **Inputs**: zero X/Y/Z (pins 2–4), trigger measured-value output (pulse pin 8 TTL,
  contact pin 9), plus "ND ready" output (pin 11).

## Caveats

- X31 (serial) and X41 (EXT) were **factory options** on ND920/ND960. The lathe
  ND930/ND970 (manual 288 026-25) has no serial interface at all in some versions.
  Check the rear panel of each unit.
- 99 lines is per-program and the unit stores **one** program internally (numbered
  programs live on the FE401/PC side); plan the PC tooling around swap-in-by-number.

## Next steps (empirical, with the USB-serial converter)

1. Wire DB-25: TXD/RXD crossed + GND; loop 4→5 and 6→20 on the DRO side if the
   adapter doesn't drive handshake. Set P50=9600. Open port at **9600 7E2**.
2. Send `0x02`, expect the three-axis position block — confirms wiring and framing.
3. Key in a 2-line program on the DRO, PGM → MOD → output in **EXT** (printer) mode
   first — plain ASCII listing, then in **FE** mode while capturing raw bytes.
   That reveals the program body format and the blockwise envelope.
4. Replay a modified capture back with PGM read-in armed → first PC-authored program.
5. Then: a tiny "post-processor" (CSV/G-code subset → ND960 program) + uploader script.
