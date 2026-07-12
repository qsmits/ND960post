import { describe, it, expect } from 'vitest';
import { detectContours } from '../src/core/milling.js';
import type { DxfDocument } from '../src/dxf/types.js';

function doc(entities: DxfDocument['entities']): DxfDocument {
  return { filename: 'test.dxf', entities, bounds: { min: { x: 0, y: 0 }, max: { x: 10, y: 10 } }, skipped: [], points: [] };
}

describe('detectContours', () => {
  it('reads a closed LWPOLYLINE as one contour', () => {
    const d = doc([
      { id: 'p1', layer: '0', type: 'LWPOLYLINE', closed: true,
        vertices: [ { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 } ] },
    ]);
    const { contours } = detectContours(d);
    expect(contours).toHaveLength(1);
    expect(contours[0]!.verts).toHaveLength(4);
    expect(contours[0]!.closed).toBe(true);
  });

  it('assembles a closed loop from four separate LINE segments', () => {
    const d = doc([
      { id: 'l1', layer: '0', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 10, y: 0 } },
      { id: 'l2', layer: '0', type: 'LINE', start: { x: 10, y: 0 }, end: { x: 10, y: 10 } },
      { id: 'l3', layer: '0', type: 'LINE', start: { x: 10, y: 10 }, end: { x: 0, y: 10 } },
      { id: 'l4', layer: '0', type: 'LINE', start: { x: 0, y: 10 }, end: { x: 0, y: 0 } },
    ]);
    const { contours } = detectContours(d);
    expect(contours).toHaveLength(1);
    expect(contours[0]!.verts).toHaveLength(4);
  });

  it('does not close an open polyline chain', () => {
    const d = doc([
      { id: 'l1', layer: '0', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 10, y: 0 } },
      { id: 'l2', layer: '0', type: 'LINE', start: { x: 10, y: 0 }, end: { x: 10, y: 10 } },
    ]);
    const { contours } = detectContours(d);
    expect(contours).toHaveLength(0);
  });
});

import { contourToLines, buildMillingProgram } from '../src/core/milling.js';
import { programText } from '../src/core/emit.js';
import type { Contour } from '../src/core/milling.js';

const SQUARE: Contour = { // CCW unit square 0..10
  id: 'c1', closed: true,
  verts: [ { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 } ],
};

describe('contourToLines', () => {
  it('inside pocket: min faces R+, max faces R-', () => {
    const { lines, warnings } = contourToLines(SQUARE, { side: 'inside' });
    expect(warnings).toHaveLength(0);
    // walk order from edge 0: bottom(Y0), right(X10), top(Y10), left(X0)
    expect(lines.map((l) => `${l.axis}${l.value} ${l.comp}`)).toEqual([
      'Y0 R+', 'X10 R-', 'Y10 R-', 'X0 R+',
    ]);
  });

  it('outside boss flips every comp', () => {
    const { lines } = contourToLines(SQUARE, { side: 'outside' });
    expect(lines.map((l) => l.comp)).toEqual(['R-', 'R+', 'R+', 'R-']);
  });

  it('on-line makes every comp R0', () => {
    const { lines } = contourToLines(SQUARE, { side: 'on-line' });
    expect(lines.every((l) => l.comp === 'R0')).toBe(true);
  });

  it('direction=reverse reorders rows but leaves comps unchanged per face', () => {
    const fwd = contourToLines(SQUARE, { side: 'inside', direction: 'forward' }).lines;
    const rev = contourToLines(SQUARE, { side: 'inside', direction: 'reverse' }).lines;
    // same set of (axis,value,comp) triples, different order
    const key = (l: typeof fwd[number]) => `${l.axis}${l.value}${l.comp}`;
    expect(new Set(rev.map(key))).toEqual(new Set(fwd.map(key)));
    expect(rev.map(key)).not.toEqual(fwd.map(key));
    // the face X10 keeps R- in both directions (comp is geometry, not travel)
    expect(rev.find((l) => l.axis === 'X' && l.value === 10)!.comp).toBe('R-');
  });

  it('skips a non-axis-parallel edge with a warning', () => {
    const tri: Contour = { id: 't', closed: true, verts: [ { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 } ] };
    const { lines, warnings } = contourToLines(tri, { side: 'inside' });
    // the diagonal (10,10)->(0,0) is skipped
    expect(warnings.length).toBe(1);
    expect(lines).toHaveLength(2);
  });
});

describe('buildMillingProgram', () => {
  it('wraps lines into a numbered program and emits Klartext', () => {
    const { lines } = contourToLines(SQUARE, { side: 'inside' });
    const [pgm] = buildMillingProgram(lines, { startNumber: 0 });
    expect(pgm!.number).toBe(0);
    const text = programText(pgm!);
    expect(text).toContain('0 BEGIN PGM 0 MM');
    expect(text).toContain(' Y+0.000 R+');
    expect(text).toContain(' X+10.000 R-');
  });
});

import { millingSheet } from '../src/core/milling.js';

describe('millingSheet', () => {
  it('lists ordered faces with axis, target and comp', () => {
    const { lines } = contourToLines(SQUARE, { side: 'inside' });
    const sheet = millingSheet(lines, { title: 'part.dxf', datum: 'DXF origin (0,0)', side: 'inside' });
    expect(sheet).toContain('part.dxf');
    expect(sheet).toContain('Cutter side: inside');
    expect(sheet).toMatch(/verify R\+.*test cut/i);
    expect(sheet).toContain('| 1 | Y | 0.000 | abs | R+ |');
    expect(sheet).toContain('Total moves: 4');
  });
});

import type { MillVertex } from '../src/core/milling.js';

describe('contourToLines — bulge + Z', () => {
  it('skips a bulged (arc) edge with a warning', () => {
    // square where the bottom edge (vertex 0 -> 1) is an arc (bulge on vertex 0)
    const c = { id: 'c', closed: true, verts: [
      { x: 0, y: 0, bulge: 0.5 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 },
    ] as MillVertex[] };
    const { lines, warnings } = contourToLines(c, { side: 'inside' });
    expect(warnings.some((w) => /arc|bulge/i.test(w))).toBe(true);
    expect(lines).toHaveLength(3); // 3 straight edges emit, the bulged one is skipped
  });

  it('wraps a pocket with Z plunge and retract', () => {
    const { lines } = contourToLines(SQUARE, { side: 'inside', plungeZ: -4, retractZ: 2 });
    expect(lines[0]).toEqual({ kind: 'pos', axis: 'Z', value: -4, incremental: false, comp: null });
    expect(lines[lines.length - 1]).toEqual({ kind: 'pos', axis: 'Z', value: 2, incremental: false, comp: null });
    // 4 XY rows between the two Z rows
    expect(lines.filter((l) => l.axis !== 'Z')).toHaveLength(4);
  });
});
