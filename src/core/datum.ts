import type { Bounds, Point } from '../dxf/types.js';
import type { Hole } from './holes.js';

/** Where the operator will set DRO zero on the physical part. All emitted
 *  target coordinates are relative to this point. */
export type Datum =
  | { kind: 'origin' }                       // DXF (0,0) as-is
  | { kind: 'corner'; corner: Corner }       // a bounding-box corner or center
  | { kind: 'hole'; holeId: string }         // a specific hole becomes (0,0)
  | { kind: 'point'; at: Point };            // an explicit coordinate

export type Corner =
  | 'bottom-left' | 'bottom-right' | 'top-left' | 'top-right' | 'center';

function cornerPoint(b: Bounds, corner: Corner): Point {
  switch (corner) {
    case 'bottom-left':  return { x: b.min.x, y: b.min.y };
    case 'bottom-right': return { x: b.max.x, y: b.min.y };
    case 'top-left':     return { x: b.min.x, y: b.max.y };
    case 'top-right':    return { x: b.max.x, y: b.max.y };
    case 'center':       return { x: (b.min.x + b.max.x) / 2, y: (b.min.y + b.max.y) / 2 };
  }
}

/** Resolve a datum to the reference point (in DXF coordinates) that maps to (0,0). */
export function datumOrigin(datum: Datum, holes: Hole[], bounds: Bounds): Point {
  switch (datum.kind) {
    case 'origin': return { x: 0, y: 0 };
    case 'point':  return datum.at;
    case 'corner': return cornerPoint(bounds, datum.corner);
    case 'hole': {
      const h = holes.find((x) => x.id === datum.holeId);
      if (!h) throw new Error(`datum hole '${datum.holeId}' not found`);
      return { x: h.x, y: h.y };
    }
  }
}

/** Translate holes so the datum reference point becomes (0,0). */
export function applyDatum(holes: Hole[], datum: Datum, bounds: Bounds): Hole[] {
  const o = datumOrigin(datum, holes, bounds);
  return holes.map((h) => ({ ...h, x: h.x - o.x, y: h.y - o.y }));
}
