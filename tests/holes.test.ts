import { describe, it, expect } from 'vitest';
import { parseDxf } from '../src/dxf/parse.js';
import { detectHoles, dedupeConcentric, diameters, type Hole } from '../src/core/holes.js';
import { circlesDxf } from './dxfgen.js';

describe('detectHoles', () => {
  it('extracts circle centers and diameters (2·radius)', () => {
    const doc = parseDxf('t.dxf', circlesDxf([
      { x: 10, y: 20, r: 2.5 },
      { x: 30, y: 20, r: 4 },
    ], 4));
    const holes = detectHoles(doc);
    expect(holes.length).toBe(2);
    expect(holes[0]).toMatchObject({ x: 10, y: 20, dia: 5 });
    expect(holes[1]).toMatchObject({ x: 30, y: 20, dia: 8 });
  });

  it('filters by diameter window (drop the outline)', () => {
    const doc = parseDxf('t.dxf', circlesDxf([
      { x: 0, y: 0, r: 100 },   // outline
      { x: 10, y: 10, r: 3 },
    ], 4));
    const holes = detectHoles(doc, { maxDia: 50 });
    expect(holes.length).toBe(1);
    expect(holes[0]!.dia).toBe(6);
  });

  it('restricts to named layers', () => {
    const doc = parseDxf('t.dxf', circlesDxf([
      { x: 1, y: 1, r: 2, layer: 'HOLES' },
      { x: 2, y: 2, r: 2, layer: 'DECOR' },
    ], 4));
    expect(detectHoles(doc, { layers: ['holes'] }).length).toBe(1);
  });

  it('scales inch DXF to mm', () => {
    const doc = parseDxf('t.dxf', circlesDxf([{ x: 1, y: 0, r: 0.5 }], 1));
    const holes = detectHoles(doc);
    expect(holes[0]!.x).toBeCloseTo(25.4, 6);
    expect(holes[0]!.dia).toBeCloseTo(25.4, 6);
  });
});

describe('dedupeConcentric', () => {
  it('merges coincident circles keeping the smallest diameter', () => {
    const holes: Hole[] = [
      { id: 'a', x: 5, y: 5, dia: 12, layer: '0' }, // counterbore
      { id: 'b', x: 5.005, y: 4.998, dia: 6, layer: '0' }, // through-drill
    ];
    const out = dedupeConcentric(holes, 0.05);
    expect(out.length).toBe(1);
    expect(out[0]!.dia).toBe(6);
  });
});

describe('diameters', () => {
  it('returns distinct diameters ascending', () => {
    const holes: Hole[] = [
      { id: '1', x: 0, y: 0, dia: 6, layer: '0' },
      { id: '2', x: 1, y: 0, dia: 3, layer: '0' },
      { id: '3', x: 2, y: 0, dia: 6, layer: '0' },
    ];
    expect(diameters(holes)).toEqual([3, 6]);
  });
});
