import { describe, it, expect } from 'vitest';
import { buildPrograms, MAX_LINES } from '../src/core/program.js';
import type { Hole } from '../src/core/holes.js';

function holes(n: number): Hole[] {
  return Array.from({ length: n }, (_, i) => ({ id: String(i), x: i, y: i * 2, dia: 6, layer: '0' }));
}

describe('buildPrograms', () => {
  it('emits an X then Y line per hole, absolute R0 by default', () => {
    const [p] = buildPrograms(holes(2));
    expect(p!.lines.length).toBe(4);
    expect(p!.lines[0]).toMatchObject({ axis: 'X', value: 0, incremental: false, comp: 'R0' });
    expect(p!.lines[1]).toMatchObject({ axis: 'Y', value: 0 });   // hole 0 is at (0,0)
    expect(p!.lines[2]).toMatchObject({ axis: 'X', value: 1 });   // hole 1 at (1,2)
    expect(p!.lines[3]).toMatchObject({ axis: 'Y', value: 2 });
  });

  it('splits into 99-line programs without splitting a hole', () => {
    // 60 holes × 2 lines = 120 lines → 2 programs (49 + 11 holes)
    const progs = buildPrograms(holes(60));
    expect(progs.length).toBe(2);
    expect(progs[0]!.lines.length).toBeLessThanOrEqual(MAX_LINES);
    expect(progs[0]!.lines.length % 2).toBe(0); // whole holes only
    expect(progs[0]!.number).toBe(1);
    expect(progs[1]!.number).toBe(2);
    const totalLines = progs.reduce((s, p) => s + p.lines.length, 0);
    expect(totalLines).toBe(120);
  });

  it('honours startNumber and emitZ', () => {
    const [p] = buildPrograms(holes(1), { startNumber: 5, emitZ: true });
    expect(p!.number).toBe(5);
    expect(p!.lines.length).toBe(3); // X, Y, Z
    expect(p!.lines[2]).toMatchObject({ axis: 'Z', comp: null });
  });

  it('produces one empty program for no holes', () => {
    const progs = buildPrograms([]);
    expect(progs.length).toBe(1);
    expect(progs[0]!.lines.length).toBe(0);
  });
});
