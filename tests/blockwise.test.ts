import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import {
  CTRL, bcc, encodeBlock, parseBlocks, decodeDump, programFrames, headerPayload,
} from '../src/serial/blockwise.js';
import type { Program } from '../src/core/program.js';

const FIXTURE = new URL('../fixtures/captured-program-1.bin', import.meta.url);

describe('bcc', () => {
  it('matches the captured header block check (XOR of SOH..ETB)', () => {
    // 01 5A 31 41 17 -> 3C
    expect(bcc(Uint8Array.from([0x01, 0x5a, 0x31, 0x41, 0x17]))).toBe(0x3c);
  });
});

describe('encodeBlock', () => {
  it('reproduces the captured header block byte-for-byte', () => {
    const b = encodeBlock(CTRL.SOH, 'Z1A');
    expect([...b]).toEqual([0x01, 0x5a, 0x31, 0x41, 0x17, 0x3c]);
  });
});

describe('captured fixture round-trip', () => {
  const raw = new Uint8Array(readFileSync(FIXTURE));

  it('parses into a header + 101 content blocks, all BCC-valid', () => {
    const blocks = parseBlocks(raw);
    expect(blocks.length).toBe(102);
    expect(blocks.every((b) => b.bccOk)).toBe(true);
  });

  it('re-encoding each block reproduces its checksum', () => {
    for (const b of parseBlocks(raw)) {
      const re = encodeBlock(b.ctrl, b.payload, b.terminator);
      expect(re[re.length - 1]).toBe(b.bccByte);
    }
  });

  it('decodes to program 1 with the expected lines', () => {
    const d = decodeDump(raw);
    expect(d.number).toBe(1);
    expect(d.allBccOk).toBe(true);
    expect(d.lines.length).toBe(101);
    expect(d.lines[0]).toBe('0 BEGIN PGM 1 MM');
    expect(d.lines[1]).toBe('1  X+10.000 R0');
    expect(d.lines[2]).toBe('2  Y+20.000 R0');
    expect(d.lines[4]).toBe('4 STOP');
    expect(d.lines[100]).toBe('100 END PGM 1 MM');
  });
});

describe('programFrames', () => {
  it('builds SOH header, one STX block per line, and an ETX/SUB end marker', () => {
    const prog: Program = {
      number: 2, units: 'MM',
      lines: [{ kind: 'pos', axis: 'X', value: 5, incremental: false, comp: 'R0' }],
    };
    const f = programFrames(prog);
    expect(headerPayload(prog)).toBe('Z2A');
    expect(f.header[0]).toBe(CTRL.SOH);
    // BEGIN + 1 content + END = 3 line blocks (unpadded)
    expect(f.lines.length).toBe(3);
    expect(f.lines.every((b) => b[0] === CTRL.STX)).toBe(true);
    expect([...f.end]).toEqual([CTRL.ETX, CTRL.SUB]);
  });
});
