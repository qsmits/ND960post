import type { Program } from '../core/program.js';
import { programLineStrings, type EmitOptions } from '../core/emit.js';

/** Heidenhain FE blockwise control characters. */
export const CTRL = {
  SOH: 0x01, STX: 0x02, ETX: 0x03, EOT: 0x04, ENQ: 0x05, ACK: 0x06,
  XON: 0x11, XOFF: 0x13, NAK: 0x15, ETB: 0x17, SUB: 0x1a,
} as const;

/** Block check character: XOR of every byte from the start control character
 *  through the terminator (ETB/ETX), inclusive. Verified against hardware. */
export function bcc(block: Uint8Array): number {
  let x = 0;
  for (const b of block) x ^= b;
  return x & 0xff;
}

/** Encode one block: `<ctrl> <ascii payload> <ETB> <BCC>`. */
export function encodeBlock(ctrl: number, payload: string, terminator: number = CTRL.ETB): Uint8Array {
  const body = [ctrl, ...asciiBytes(payload), terminator];
  const arr = new Uint8Array(body.length + 1);
  arr.set(body, 0);
  arr[body.length] = bcc(Uint8Array.from(body));
  return arr;
}

function asciiBytes(s: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i) & 0x7f);
  return out;
}

/** The header block payload for a program: `Z<number>A` (observed on hardware;
 *  the leading `Z` and trailing `A` are fixed tags, the middle is the program
 *  number). */
export function headerPayload(program: Program): string {
  return `Z${program.number}A`;
}

export type Frames = {
  header: Uint8Array;
  lines: Uint8Array[];   // one block per BEGIN/content/STOP/END line string
  end: Uint8Array;       // ETX SUB
};

/** Build all frames to transmit a program over serial (FE blockwise). */
export function programFrames(program: Program, opts: EmitOptions = {}): Frames {
  const header = encodeBlock(CTRL.SOH, headerPayload(program));
  const lines = programLineStrings(program, opts).map((s) => encodeBlock(CTRL.STX, s));
  const end = Uint8Array.from([CTRL.ETX, CTRL.SUB]);
  return { header, lines, end };
}

export type ParsedBlock = {
  ctrl: number;
  payload: string;
  terminator: number;
  bccByte: number;
  bccOk: boolean;
};

/**
 * Parse a raw byte dump (as captured from the DRO's program output) into blocks.
 * Walks SOH/STX blocks up to their ETB/ETX terminator + BCC byte; stray bytes
 * (leading noise, trailing ETX/SUB) are skipped.
 */
export function parseBlocks(raw: Uint8Array): ParsedBlock[] {
  const blocks: ParsedBlock[] = [];
  let i = 0;
  const n = raw.length;
  while (i < n) {
    const b = raw[i]!;
    if (b === CTRL.SOH || b === CTRL.STX) {
      let j = i + 1;
      while (j < n && raw[j] !== CTRL.ETB && raw[j] !== CTRL.ETX) j++;
      if (j >= n) break;
      const terminator = raw[j]!;
      const blockBytes = raw.subarray(i, j + 1); // ctrl..terminator
      const bccByte = j + 1 < n ? raw[j + 1]! : -1;
      const payload = asciiString(raw.subarray(i + 1, j));
      blocks.push({
        ctrl: b,
        payload,
        terminator,
        bccByte,
        bccOk: bccByte === bcc(blockBytes),
      });
      i = j + 2; // skip terminator + BCC
    } else {
      i++;
    }
  }
  return blocks;
}

function asciiString(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return s;
}

export type DecodedDump = {
  /** Program number parsed from the SOH header (`Z<n>A`), or null. */
  number: number | null;
  /** Text of each STX (content) line block, in order. */
  lines: string[];
  /** True when every block's BCC checked out. */
  allBccOk: boolean;
};

/** Decode a captured dump into the program number and content-line strings. */
export function decodeDump(raw: Uint8Array): DecodedDump {
  const blocks = parseBlocks(raw);
  let number: number | null = null;
  const lines: string[] = [];
  let allBccOk = true;
  for (const b of blocks) {
    if (!b.bccOk) allBccOk = false;
    if (b.ctrl === CTRL.SOH) {
      const m = /^Z(\d+)A$/.exec(b.payload.trim());
      if (m) number = Number(m[1]);
    } else if (b.ctrl === CTRL.STX) {
      lines.push(b.payload);
    }
  }
  return { number, lines, allBccOk };
}
