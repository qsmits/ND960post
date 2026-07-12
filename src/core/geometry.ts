import type { Point } from '../dxf/types.js';

const TAU = 2 * Math.PI;

/** Infinite-line intersection of line A(a1,a2) and line B(b1,b2). Null if parallel. */
export function lineIntersection(a1: Point, a2: Point, b1: Point, b2: Point): Point | null {
  const d1x = a2.x - a1.x, d1y = a2.y - a1.y;
  const d2x = b2.x - b1.x, d2y = b2.y - b1.y;
  const denom = d1x * d2y - d1y * d2x;
  if (Math.abs(denom) < 1e-9) return null;
  const t = ((b1.x - a1.x) * d2y - (b1.y - a1.y) * d2x) / denom;
  return { x: a1.x + t * d1x, y: a1.y + t * d1y };
}

/**
 * Sample a DXF polyline bulge segment as points along the arc. Bulge = tan(¼·
 * included angle); positive = CCW. Formula ported from agie-processor's proven
 * bulgeToArc (src/chain/geometry.ts). Returns `steps` points from just after
 * `start` through `end` (so a caller does `M start` then `L` each point);
 * returns `[end]` for a straight segment.
 */
export function bulgeArcPoints(start: Point, end: Point, bulge: number, steps = 16): Point[] {
  if (!bulge) return [end];
  const chord = Math.hypot(end.x - start.x, end.y - start.y);
  if (chord === 0) return [end];
  const ccw = bulge > 0;
  const b = Math.abs(bulge);
  const halfChord = chord / 2;
  const sag = halfChord * b;                               // sagitta
  const radius = (halfChord * halfChord + sag * sag) / (2 * sag);
  const mid = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
  const d = radius - sag;                                  // midpoint→center distance
  const perpX = -(end.y - start.y) / chord, perpY = (end.x - start.x) / chord;
  const sign = ccw ? 1 : -1;
  const cx = mid.x + sign * d * perpX;
  const cy = mid.y + sign * d * perpY;
  const a0 = Math.atan2(start.y - cy, start.x - cx);
  const a1 = Math.atan2(end.y - cy, end.x - cx);
  let sweep = ccw ? a1 - a0 : a0 - a1;
  sweep = ((sweep % TAU) + TAU) % TAU;
  if (sweep === 0) sweep = TAU;
  const pts: Point[] = [];
  for (let i = 1; i <= steps; i++) {
    const ang = ccw ? a0 + sweep * (i / steps) : a0 - sweep * (i / steps);
    pts.push({ x: cx + radius * Math.cos(ang), y: cy + radius * Math.sin(ang) });
  }
  return pts;
}
