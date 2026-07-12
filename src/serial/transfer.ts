import type { Program } from '../core/program.js';
import type { EmitOptions } from '../core/emit.js';
import { CTRL, bcc, programFrames, type DecodedDump } from './blockwise.js';
import { decodeDump } from './blockwise.js';

/** Byte-level serial transport, injected so the protocol logic is testable
 *  without hardware. `readByte` resolves to a byte or null on timeout. */
export interface SerialIO {
  write(bytes: Uint8Array): void | Promise<void>;
  readByte(timeoutMs: number): Promise<number | null>;
}

export type TransferEvent = { at: number; kind: string; detail?: string };

export type SendOptions = EmitOptions & {
  ackTimeoutMs?: number;   // per-block wait for ACK/NAK (default 4000)
  retries?: number;        // resend attempts per block on NAK/timeout (default 3)
  onEvent?: (e: TransferEvent) => void;
};

export type SendResult = {
  ok: boolean;
  blocksSent: number;
  events: TransferEvent[];
  error?: string;
};

/** Bytes that indicate the DRO is NOT armed for read-in (it answered our STX as
 *  a Ctrl-B measured-value request): 'X' 'Y' 'Z' '=' '?'. */
const POSITION_TEXT = new Set([0x58, 0x59, 0x5a, 0x3d, 0x3f]);

/**
 * Upload a program to the ND960 over FE blockwise, ACK-gated: send a block, wait
 * for the DRO's ACK (0x06) before the next; resend on NAK (0x15); honour
 * XON/XOFF. The DRO must already be armed for read-in (INGAVE AKTIEF).
 *
 * NOTE: write is EXPERIMENTAL — verified through header+BEGIN+2 lines on
 * hardware, with a known open question (padding/header on input). Always verify
 * by reading the program back. See ND960-serial-protocol.md.
 */
export async function sendProgram(io: SerialIO, program: Program, opts: SendOptions = {}): Promise<SendResult> {
  const ackTimeout = opts.ackTimeoutMs ?? 4000;
  const retries = opts.retries ?? 3;
  const events: TransferEvent[] = [];
  let n = 0;
  const log = (kind: string, detail?: string) => {
    const e = { at: n, kind, detail };
    events.push(e);
    opts.onEvent?.(e);
  };

  const { header, lines, end } = programFrames(program, opts);
  const frames = [header, ...lines];

  for (let i = 0; i < frames.length; i++) {
    n = i;
    let acked = false;
    for (let attempt = 0; attempt <= retries; attempt++) {
      await io.write(frames[i]!);
      log('sent', attempt ? `block ${i} (retry ${attempt})` : `block ${i}`);
      const verdict = await waitAck(io, ackTimeout);
      log('reply', `${verdict} @ block ${i}`);
      if (verdict === 'ACK') { acked = true; break; }
      if (verdict === 'WRONGMODE') {
        return { ok: false, blocksSent: i, events, error: 'DRO not armed for read-in (answered with measured-value text)' };
      }
      if (verdict === 'TIMEOUT' && i === 0) {
        return { ok: false, blocksSent: 0, events, error: 'no ACK for header block — DRO not armed or wrong handshake' };
      }
      // NAK or (TIMEOUT on later block): loop and resend
    }
    if (!acked) {
      return { ok: false, blocksSent: i, events, error: `no ACK at block ${i} after ${retries} retries` };
    }
  }

  await io.write(end);
  log('sent', 'ETX SUB (end)');
  return { ok: true, blocksSent: frames.length, events };
}

type AckVerdict = 'ACK' | 'NAK' | 'TIMEOUT' | 'WRONGMODE';

async function waitAck(io: SerialIO, timeoutMs: number): Promise<AckVerdict> {
  const deadline = Date.now() + timeoutMs;
  let posHits = 0;
  while (Date.now() < deadline) {
    const b = await io.readByte(Math.max(1, deadline - Date.now()));
    if (b == null) continue;
    if (b === CTRL.ACK) return 'ACK';
    if (b === CTRL.NAK) return 'NAK';
    if (b === CTRL.XOFF) {
      // pause: read until XON (or an ACK/NAK arrives anyway)
      const pauseDeadline = Date.now() + 12000;
      while (Date.now() < pauseDeadline) {
        const c = await io.readByte(200);
        if (c == null) continue;
        if (c === CTRL.XON) break;
        if (c === CTRL.ACK) return 'ACK';
        if (c === CTRL.NAK) return 'NAK';
      }
      continue;
    }
    if (POSITION_TEXT.has(b)) {
      posHits++;
      if (posHits >= 2) return 'WRONGMODE';
    }
  }
  return 'TIMEOUT';
}

export type ReceiveOptions = {
  firstByteTimeoutMs?: number; // wait for the transfer to start (default 120000)
  idleTimeoutMs?: number;      // give up after this much silence mid-transfer (default 15000)
  onEvent?: (e: TransferEvent) => void;
};

export type ReceiveResult = DecodedDump & {
  ok: boolean;
  raw: Uint8Array;
  events: TransferEvent[];
  error?: string;
};

/**
 * Receive a program the DRO is outputting (FE blockwise): read each block,
 * verify its BCC, ACK it (NAK on bad BCC) so the DRO continues, until the
 * ETX/SUB (or EOT) end marker. This direction is proven on hardware.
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
      // consume a trailing SUB if present
      await io.readByte(500);
      break;
    }
    b = await io.readByte(idleTimeout);
  }

  const decoded = decodeDump(Uint8Array.from(raw));
  return { ok: true, raw: Uint8Array.from(raw), ...decoded, events };
}
