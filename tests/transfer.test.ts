import { describe, it, expect } from 'vitest';
import { sendProgram, receiveProgram, type SerialIO } from '../src/serial/transfer.js';
import { CTRL, programFrames } from '../src/serial/blockwise.js';
import { programLineStrings } from '../src/core/emit.js';
import type { Program } from '../src/core/program.js';

const PROG: Program = {
  number: 1, units: 'MM',
  lines: [
    { kind: 'pos', axis: 'X', value: 10, incremental: false, comp: 'R0' },
    { kind: 'pos', axis: 'Y', value: 20, incremental: false, comp: 'R0' },
  ],
};

const ascii = (bytes: number[]) => String.fromCharCode(...bytes);

/** Fake DRO in EXT read-in mode: feeds a scripted rx stream (XON first), records
 *  everything written to it. */
class FakeExtDro implements SerialIO {
  written: number[] = [];
  private rx: number[];
  constructor(rxScript: number[]) { this.rx = [...rxScript]; }
  async write(bytes: Uint8Array) { for (const b of bytes) this.written.push(b); }
  async readByte(): Promise<number | null> { return this.rx.length ? this.rx.shift()! : null; }
}

describe('sendProgram (EXT: plain text + XON/XOFF + ETX SUB)', () => {
  it('streams the full table as plain CRLF text after XON and ends with ETX SUB', async () => {
    const dro = new FakeExtDro([CTRL.XON]);
    const r = await sendProgram(dro, PROG, { termDelayMs: 0 });
    expect(r.ok).toBe(true);
    expect(r.xonSeen).toBe(true);
    // ends with ETX SUB
    expect(dro.written.slice(-2)).toEqual([CTRL.ETX, CTRL.SUB]);
    // body (minus terminator) is the padded 99-line table as CRLF lines
    const body = ascii(dro.written.slice(0, -2));
    expect(body.endsWith('\r\n')).toBe(true);
    const lines = body.split('\r\n').slice(0, -1); // drop trailing empty
    expect(lines).toEqual(programLineStrings(PROG, { pad: true }));
    expect(lines[0]).toBe('0 BEGIN PGM 1 MM');
    expect(lines).toContain('1  X+10.000 R0');
    expect(lines.at(-1)).toBe('100 END PGM 1 MM');
    // no blockwise control bytes in the body
    expect(dro.written.slice(0, -2)).not.toContain(CTRL.STX);
    expect(dro.written.slice(0, -2)).not.toContain(CTRL.ETB);
  });

  it('aborts cleanly if the DRO never sends XON (wrong mode / not armed)', async () => {
    const dro = new FakeExtDro([]); // never sends XON
    const r = await sendProgram(dro, PROG, { xonTimeoutMs: 40, termDelayMs: 0 });
    expect(r.ok).toBe(false);
    expect(r.xonSeen).toBe(false);
    expect(r.error).toMatch(/XON/);
    expect(dro.written.length).toBe(0);
  });

  it('honours an XOFF/XON pause mid-stream and still completes', async () => {
    const dro = new FakeExtDro([CTRL.XON, CTRL.XOFF, CTRL.XON]);
    const r = await sendProgram(dro, PROG, { maxPauseMs: 500, termDelayMs: 0 });
    expect(r.ok).toBe(true);
    const lines = ascii(dro.written.slice(0, -2)).split('\r\n').slice(0, -1);
    expect(lines).toEqual(programLineStrings(PROG, { pad: true }));
  });
});

/** Fake DRO for the RECEIVE path: streams `frames` block-by-block, advancing only
 *  after the receiver ACKs, then sends the end marker. */
class FakeSender implements SerialIO {
  private q: number[] = [];
  private pending: Uint8Array[];
  private awaitingAck = false;
  constructor(frames: Uint8Array[], private end: Uint8Array | null) {
    this.pending = [...frames];
    this.advance();
  }
  private advance() {
    const f = this.pending.shift();
    if (f) { this.q.push(...f); this.awaitingAck = true; }
    else if (this.end) { this.q.push(...this.end); this.end = null; }
  }
  async write(bytes: Uint8Array) {
    for (const b of bytes) if (b === CTRL.ACK && this.awaitingAck) { this.awaitingAck = false; this.advance(); }
  }
  async readByte(): Promise<number | null> { return this.q.length ? this.q.shift()! : null; }
}

describe('receiveProgram (FE blockwise)', () => {
  it('reads a streamed program, ACKing each block, and decodes it', async () => {
    const f = programFrames(PROG);
    const dro = new FakeSender([f.header, ...f.lines], f.end);
    const r = await receiveProgram(dro, { firstByteTimeoutMs: 500, idleTimeoutMs: 200 });
    expect(r.ok).toBe(true);
    expect(r.number).toBe(1);
    expect(r.allBccOk).toBe(true);
    expect(r.lines[0]).toBe('0 BEGIN PGM 1 MM');
    expect(r.lines).toContain('1  X+10.000 R0');
    expect(r.lines.at(-1)).toBe('3 END PGM 1 MM');
  });
});
