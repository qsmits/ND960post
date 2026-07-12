import type { Program } from '../core/program.js';
import { programLineStrings } from '../core/emit.js';
import { CTRL, bcc, type DecodedDump } from './blockwise.js';
import { decodeDump } from './blockwise.js';

/** Byte-level serial transport, injected so the protocol logic is testable
 *  without hardware. `readByte` resolves to a byte or null on timeout. */
export interface SerialIO {
  write(bytes: Uint8Array): void | Promise<void>;
  readByte(timeoutMs: number): Promise<number | null>;
}

export type TransferEvent = { at: number; kind: string; detail?: string };

// ---------------------------------------------------------------------------
// WRITE (program INTO the DRO) — EXT mode, plain text + XON/XOFF + ETX SUB.
//
// Verified on hardware. The DRO's import protocol must be set to EXT (not FE).
// FE is the blockwise protocol (SOH/STX/ETB/BCC) whose per-block handshake
// overruns the DRO's small buffer; EXT is "standard data format" = plain ASCII
// Klartext with XON/XOFF software flow control. Sequence:
//   1. DRO armed for read-in sends XON (0x11) = "ready, send data".
//   2. We stream the full 99-line program table as plain CRLF lines, pausing on
//      XOFF (0x13) and resuming on XON.
//   3. We send ETX SUB (0x03 0x1A); the DRO commits and leaves read-in.
// ---------------------------------------------------------------------------

export type SendOptions = {
  /** Max time to wait for the DRO's initial XON (default 40000 ms). */
  xonTimeoutMs?: number;
  /** Optional per-line pacing in ms (default 0 — the DRO keeps up at 9600). */
  lineGapMs?: number;
  /** Max time to stay paused on an XOFF before giving up (default 15000 ms). */
  maxPauseMs?: number;
  /** Delay after the last line before the ETX SUB terminator, ms (default 0).
   *  Not needed in practice — an immediate terminator commits fine; retained as
   *  a safety knob. (The FORMAATFOUT once blamed on this was a program-number
   *  mismatch, not timing.) */
  termDelayMs?: number;
  onEvent?: (e: TransferEvent) => void;
};

export type SendResult = {
  ok: boolean;
  bytesSent: number;
  xonSeen: boolean;
  events: TransferEvent[];
  error?: string;
};

function asciiBytes(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0x7f;
  return out;
}

/**
 * Upload a program to the ND960 over EXT (plain text + XON/XOFF). The DRO must
 * have its import protocol set to EXT and be armed for read-in (INGAVE AKTIEF).
 * The full 99-line table is streamed as plain CRLF Klartext, honouring XON/XOFF,
 * then closed with ETX SUB so the DRO commits.
 */
export async function sendProgram(io: SerialIO, program: Program, opts: SendOptions = {}): Promise<SendResult> {
  const xonTimeout = opts.xonTimeoutMs ?? 40000;
  const maxPause = opts.maxPauseMs ?? 15000;
  const events: TransferEvent[] = [];
  let bytesSent = 0;
  const log = (kind: string, detail?: string) => {
    const e = { at: bytesSent, kind, detail };
    events.push(e);
    opts.onEvent?.(e);
  };

  // 1. Wait for the DRO's initial XON (sent when it enters read-in).
  const deadline = Date.now() + xonTimeout;
  let xonSeen = false;
  while (Date.now() < deadline) {
    const b = await io.readByte(Math.max(1, Math.min(1000, deadline - Date.now())));
    if (b == null) continue;
    log('rx', `0x${b.toString(16)}`);
    if (b === CTRL.XON) { xonSeen = true; break; }
  }
  if (!xonSeen) {
    return { ok: false, bytesSent: 0, xonSeen: false, events, error: 'no XON from DRO — is its import protocol set to EXT and armed for read-in?' };
  }
  log('xon', 'ready — streaming');

  // Poll for flow-control bytes without blocking long.
  let paused = false;
  const pollFlow = async () => {
    let b: number | null;
    while ((b = await io.readByte(1)) != null) {
      if (b === CTRL.XOFF) { paused = true; log('flow', 'XOFF'); }
      else if (b === CTRL.XON) { paused = false; log('flow', 'XON'); }
    }
  };

  // 2. Stream the full table as plain CRLF lines.
  const lines = programLineStrings(program, { pad: true });
  for (const line of lines) {
    await pollFlow();
    if (paused) {
      const pauseDeadline = Date.now() + maxPause;
      while (paused && Date.now() < pauseDeadline) {
        const b = await io.readByte(100);
        if (b === CTRL.XON) { paused = false; log('flow', 'XON'); }
        else if (b === CTRL.XOFF) { paused = true; }
      }
    }
    const bytes = asciiBytes(line + '\r\n');
    await io.write(bytes);
    bytesSent += bytes.length;
    if (opts.lineGapMs) await new Promise((r) => setTimeout(r, opts.lineGapMs));
  }

  // 3. Send the end marker → commit. (No delay needed; immediate is fine.)
  const termDelay = opts.termDelayMs ?? 0;
  if (termDelay) {
    log('settle', `${termDelay}ms before terminator`);
    await new Promise((r) => setTimeout(r, termDelay));
  }
  await io.write(Uint8Array.from([CTRL.ETX, CTRL.SUB]));
  bytesSent += 2;
  log('end', 'ETX SUB');
  return { ok: true, bytesSent, xonSeen: true, events };
}

// ---------------------------------------------------------------------------
// READ (program OUT of the DRO) — FE blockwise (unchanged, confirmed).
// ---------------------------------------------------------------------------

export type ReceiveOptions = {
  firstByteTimeoutMs?: number;
  idleTimeoutMs?: number;
  onEvent?: (e: TransferEvent) => void;
};

export type ReceiveResult = DecodedDump & {
  ok: boolean;
  raw: Uint8Array;
  events: TransferEvent[];
  error?: string;
};

/**
 * Receive a program the DRO outputs (FE blockwise): read each block, verify its
 * BCC, ACK it (NAK on bad BCC) so the DRO continues, until the ETX/SUB (or EOT)
 * end marker.
 */
export async function receiveProgram(io: SerialIO, opts: ReceiveOptions = {}): Promise<ReceiveResult> {
  const firstTimeout = opts.firstByteTimeoutMs ?? 120000;
  const idleTimeout = opts.idleTimeoutMs ?? 15000;
  const events: TransferEvent[] = [];
  const raw: number[] = [];
  const log = (kind: string, detail?: string) => {
    const e = { at: raw.length, kind, detail };
    events.push(e);
    opts.onEvent?.(e);
  };

  let b = await io.readByte(firstTimeout);
  if (b == null) {
    return { ok: false, raw: Uint8Array.from(raw), lines: [], number: null, allBccOk: false, events, error: 'no data — trigger the DRO program output' };
  }

  while (b != null) {
    raw.push(b);
    if (b === CTRL.SOH || b === CTRL.STX) {
      const block: number[] = [b];
      let term: number | null = null;
      const blockDeadline = Date.now() + 8000;
      while (Date.now() < blockDeadline) {
        const c = await io.readByte(500);
        if (c == null) continue;
        raw.push(c); block.push(c);
        if (c === CTRL.ETB || c === CTRL.ETX) { term = c; break; }
      }
      const bccByte = await io.readByte(1000);
      if (bccByte != null) raw.push(bccByte);
      const ok = bccByte != null && bccByte === bcc(Uint8Array.from(block));
      log('block', `${block.length}B term=${term} bcc=${ok ? 'ok' : 'BAD'}`);
      await io.write(Uint8Array.from([ok ? CTRL.ACK : CTRL.NAK]));
    } else if (b === CTRL.ETX || b === CTRL.EOT) {
      log('end', `0x${b.toString(16)}`);
      await io.readByte(500);
      break;
    }
    b = await io.readByte(idleTimeout);
  }

  const decoded = decodeDump(Uint8Array.from(raw));
  return { ok: true, raw: Uint8Array.from(raw), ...decoded, events };
}
