import { describe, it, expect } from 'vitest';
import { sendProgram, receiveProgram, type SerialIO } from '../src/serial/transfer.js';
import { CTRL, programFrames } from '../src/serial/blockwise.js';
import type { Program } from '../src/core/program.js';

const PROG: Program = {
  number: 1, units: 'MM',
  lines: [
    { kind: 'pos', axis: 'X', value: 10, incremental: false, comp: 'R0' },
    { kind: 'pos', axis: 'Y', value: 20, incremental: false, comp: 'R0' },
  ],
};

/** Fake DRO for the SEND path: responds to each written frame with bytes from
 *  a plan(writeIndex). The end marker (ETX SUB) gets no response. */
class FakeReceiver implements SerialIO {
  private q: number[] = [];
  private writes = 0;
  constructor(private plan: (i: number, frame: Uint8Array) => number[]) {}
  async write(bytes: Uint8Array) {
    if (bytes[0] === CTRL.ETX) return; // end marker
    this.q.push(...this.plan(this.writes++, bytes));
  }
  async readByte(): Promise<number | null> {
    return this.q.length ? this.q.shift()! : null;
  }
}

describe('sendProgram (ACK-gated)', () => {
  it('completes when the DRO ACKs every block', async () => {
    const dro = new FakeReceiver(() => [CTRL.ACK]);
    const r = await sendProgram(dro, PROG, { ackTimeoutMs: 200, retries: 1 });
    expect(r.ok).toBe(true);
    // header + BEGIN + 2 lines + END = 5 frames
    expect(r.blocksSent).toBe(5);
  });

  it('resends a block on NAK then succeeds', async () => {
    const dro = new FakeReceiver((i) => (i === 0 ? [CTRL.NAK] : [CTRL.ACK]));
    const r = await sendProgram(dro, PROG, { ackTimeoutMs: 200, retries: 2 });
    expect(r.ok).toBe(true);
  });

  it('aborts when the DRO answers with measured-value text (not armed)', async () => {
    const dro = new FakeReceiver(() => [0x58, 0x3d]); // 'X' '='
    const r = await sendProgram(dro, PROG, { ackTimeoutMs: 200, retries: 1 });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/not armed/);
  });

  it('aborts when the header gets no reply', async () => {
    const dro = new FakeReceiver(() => []);
    const r = await sendProgram(dro, PROG, { ackTimeoutMs: 60, retries: 1 });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/header/);
  });
});

/** Fake DRO for the RECEIVE path: streams `frames` block-by-block, advancing to
 *  the next only after the receiver ACKs, then sends the end marker. */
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
  async readByte(): Promise<number | null> {
    return this.q.length ? this.q.shift()! : null;
  }
}

describe('receiveProgram', () => {
  it('reads a streamed program, ACKing each block, and decodes it', async () => {
    const f = programFrames(PROG);
    const frames = [f.header, ...f.lines];
    const dro = new FakeSender(frames, f.end);
    const r = await receiveProgram(dro, { firstByteTimeoutMs: 500, idleTimeoutMs: 200 });
    expect(r.ok).toBe(true);
    expect(r.number).toBe(1);
    expect(r.allBccOk).toBe(true);
    expect(r.lines[0]).toBe('0 BEGIN PGM 1 MM');
    expect(r.lines).toContain('1  X+10.000 R0');
    expect(r.lines.at(-1)).toBe('3 END PGM 1 MM');
  });
});
