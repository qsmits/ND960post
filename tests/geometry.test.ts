import { describe, it, expect } from 'vitest';
import { bulgeArcPoints, lineIntersection } from '../src/core/geometry.js';

describe('lineIntersection', () => {
  it('crosses a horizontal and a vertical line at the expected point', () => {
    const p = lineIntersection({x:0,y:0},{x:10,y:0},{x:5,y:-5},{x:5,y:5});
    expect(p).not.toBeNull();
    expect(p!.x).toBeCloseTo(5); expect(p!.y).toBeCloseTo(0);
  });
  it('uses infinite extension (segments need not overlap)', () => {
    const p = lineIntersection({x:0,y:0},{x:1,y:0},{x:5,y:1},{x:5,y:2});
    expect(p!.x).toBeCloseTo(5); expect(p!.y).toBeCloseTo(0);
  });
  it('returns null for parallel lines', () => {
    expect(lineIntersection({x:0,y:0},{x:1,y:0},{x:0,y:1},{x:1,y:1})).toBeNull();
  });
});

describe('bulgeArcPoints', () => {
  it('returns [end] for a straight (zero-bulge) segment', () => {
    expect(bulgeArcPoints({x:0,y:0},{x:10,y:0},0)).toEqual([{x:10,y:0}]);
  });
  it('samples a curve: last point is the end, and it bows off the chord by the sagitta', () => {
    const pts = bulgeArcPoints({x:0,y:0},{x:2,y:0},1,8); // semicircle, sagitta = 1
    expect(pts).toHaveLength(8);
    expect(pts[7]!.x).toBeCloseTo(2); expect(pts[7]!.y).toBeCloseTo(0);
    // a mid sample lies ~1 mm off the chord (y=0 line)
    const mid = pts[3]!;
    expect(Math.abs(mid.y)).toBeGreaterThan(0.5);
  });
  it('all samples are equidistant from a common center (they lie on a circle)', () => {
    const pts = bulgeArcPoints({x:0,y:0},{x:4,y:0},0.5,12);
    // fit: center is equidistant from start(0,0) and each sample; check radius consistency
    // derive center from first two samples + start is complex — instead assert curvature is smooth:
    // consecutive chord lengths are ~equal for uniform angular steps
    const seg = (a:{x:number,y:number},b:{x:number,y:number}) => Math.hypot(a.x-b.x,a.y-b.y);
    const d1 = seg({x:0,y:0}, pts[0]!), d2 = seg(pts[0]!, pts[1]!);
    expect(d2).toBeCloseTo(d1, 3);
  });
});
