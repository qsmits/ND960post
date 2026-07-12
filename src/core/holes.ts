import type { DxfDocument, Point } from '../dxf/types.js';

/** A drillable hole: a center position plus a diameter (mm). Diameter is
 *  first-class because it drives drill grouping and, later, a shared tool
 *  library with the Fehlmann CNC. */
export type Hole = {
  id: string;
  x: number;
  y: number;
  dia: number;   // mm; 0 when unknown (e.g. from a bare POINT marker)
  layer: string;
};

export type DetectOptions = {
  /** Restrict to these layer names (case-insensitive). Undefined = all layers. */
  layers?: string[];
  /** Diameter window (mm). Circles outside are ignored (e.g. the outline). */
  minDia?: number;
  maxDia?: number;
  /** Also treat DXF POINT markers as holes (diameter = pointDia). */
  includePoints?: boolean;
  pointDia?: number;
  /** Merge circles whose centers coincide within this tolerance (mm). Used to
   *  collapse concentric counterbore/countersink circles to one hole. */
  dedupeTol?: number;
};

const DEFAULTS = {
  includePoints: false,
  pointDia: 0,
  dedupeTol: 0.01,
} as const;

function layerAllowed(layer: string, layers?: string[]): boolean {
  if (!layers || layers.length === 0) return true;
  const l = layer.toLowerCase();
  return layers.some((n) => n.toLowerCase() === l);
}

/**
 * Extract holes from a parsed DXF. Holes come from CIRCLE entities (center +
 * diameter = 2·radius) and, optionally, POINT markers. Concentric circles are
 * merged to a single hole keeping the SMALLEST diameter — a counterbore or
 * countersink is drawn as nested circles and the through-drill is the smallest.
 */
export function detectHoles(doc: DxfDocument, opts: DetectOptions = {}): Hole[] {
  const o = { ...DEFAULTS, ...opts };
  const raw: Hole[] = [];

  for (const e of doc.entities) {
    if (e.type !== 'CIRCLE') continue;
    if (!layerAllowed(e.layer, o.layers)) continue;
    const dia = e.radius * 2;
    if (o.minDia != null && dia < o.minDia) continue;
    if (o.maxDia != null && dia > o.maxDia) continue;
    raw.push({ id: e.id, x: e.center.x, y: e.center.y, dia, layer: e.layer });
  }

  if (o.includePoints) {
    for (const p of doc.points) {
      if (!layerAllowed(p.layer, o.layers)) continue;
      const dia = o.pointDia;
      if (o.minDia != null && dia < o.minDia) continue;
      if (o.maxDia != null && dia > o.maxDia) continue;
      raw.push({ id: p.id, x: p.position.x, y: p.position.y, dia, layer: p.layer });
    }
  }

  return dedupeConcentric(raw, o.dedupeTol);
}

/** Merge holes whose centers coincide within `tol`, keeping the smallest dia. */
export function dedupeConcentric(holes: Hole[], tol: number): Hole[] {
  const kept: Hole[] = [];
  for (const h of holes) {
    const hit = kept.find((k) => Math.hypot(k.x - h.x, k.y - h.y) <= tol);
    if (!hit) {
      kept.push({ ...h });
    } else if (h.dia > 0 && (hit.dia === 0 || h.dia < hit.dia)) {
      hit.dia = h.dia;
      hit.id = h.id;
    }
  }
  return kept;
}

/** Distinct diameters present, ascending, rounded to `places` decimals. */
export function diameters(holes: Hole[], places = 3): number[] {
  const set = new Set<number>();
  const f = Math.pow(10, places);
  for (const h of holes) set.add(Math.round(h.dia * f) / f);
  return [...set].sort((a, b) => a - b);
}

export function centroid(holes: Hole[]): Point {
  if (holes.length === 0) return { x: 0, y: 0 };
  let x = 0, y = 0;
  for (const h of holes) { x += h.x; y += h.y; }
  return { x: x / holes.length, y: y / holes.length };
}
