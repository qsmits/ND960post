import { describe, it, expect } from 'vitest';
import { parseDxf } from '../src/dxf/parse.js';
import { plan } from '../src/core/pipeline.js';
import { programText } from '../src/core/emit.js';
import { circlesDxf } from './dxfgen.js';

describe('plan (DXF → programs)', () => {
  const dxf = circlesDxf([
    { x: 10, y: 10, r: 1.5 },
    { x: 30, y: 10, r: 1.5 },
    { x: 30, y: 30, r: 1.5 },
  ], 4);

  it('detects holes, applies a corner datum, orders, and builds a program', () => {
    const doc = parseDxf('plate.dxf', dxf);
    const p = plan(doc, { datum: { kind: 'corner', corner: 'bottom-left' } });
    expect(p.holes.length).toBe(3);
    // bounds include the circle radius (1.5), so bottom-left corner = (8.5,8.5);
    // the (10,10) hole shifts to (1.5,1.5) and every coordinate is >= 0.
    const shifted = p.holes.find((h) => Math.abs(h.x - 1.5) < 1e-9 && Math.abs(h.y - 1.5) < 1e-9);
    expect(shifted).toBeTruthy();
    expect(p.holes.every((h) => h.x >= 0 && h.y >= 0)).toBe(true);
    expect(p.programs.length).toBe(1);
    expect(p.programs[0]!.lines.length).toBe(6); // 3 holes × 2
  });

  it('emits Klartext with BEGIN/END wrapping the holes', () => {
    const doc = parseDxf('plate.dxf', dxf);
    const p = plan(doc, { datum: { kind: 'origin' } });
    const text = programText(p.programs[0]!);
    expect(text.startsWith('0 BEGIN PGM 1 MM\n')).toBe(true);
    expect(text.trimEnd().endsWith('END PGM 1 MM')).toBe(true);
    expect(text).toContain('X+10.000 R0');
  });

  it('throws early for a missing datum hole', () => {
    const doc = parseDxf('plate.dxf', dxf);
    expect(() => plan(doc, { datum: { kind: 'hole', holeId: 'nope' } })).toThrow(/not found/);
  });
});
