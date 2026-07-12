import type { Point } from '../dxf/types.js';
import type { Hole } from './holes.js';

export type OrderOptions = {
  /** Order holes in diameter groups (fewer drill changes). Groups run
   *  ascending by diameter; within each group, nearest-neighbour. */
  groupByDiameter?: boolean;
  /** Starting point for the nearest-neighbour walk (default DRO zero). */
  start?: Point;
  /** Rounding for diameter grouping (decimals). */
  diaPlaces?: number;
};

function dist(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Greedy nearest-neighbour tour over `holes` beginning from `from`. */
function nearestNeighbour(holes: Hole[], from: Point): Hole[] {
  const remaining = [...holes];
  const out: Hole[] = [];
  let cur = from;
  while (remaining.length) {
    let bestIdx = 0;
    let bestD = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const d = dist(cur, remaining[i]!);
      if (d < bestD) { bestD = d; bestIdx = i; }
    }
    const [h] = remaining.splice(bestIdx, 1);
    out.push(h!);
    cur = h!;
  }
  return out;
}

/**
 * Order holes to reduce hand-cranking (and optionally drill changes).
 * Without grouping: a single nearest-neighbour tour from `start`.
 * With grouping: holes are partitioned by diameter (ascending); each group is
 * toured nearest-neighbour, continuing from the previous group's last hole.
 */
export function orderHoles(holes: Hole[], opts: OrderOptions = {}): Hole[] {
  const start = opts.start ?? { x: 0, y: 0 };
  if (holes.length <= 1) return [...holes];

  if (!opts.groupByDiameter) {
    return nearestNeighbour(holes, start);
  }

  const places = opts.diaPlaces ?? 3;
  const f = Math.pow(10, places);
  const key = (d: number) => Math.round(d * f) / f;

  const groups = new Map<number, Hole[]>();
  for (const h of holes) {
    const k = key(h.dia);
    let g = groups.get(k);
    if (!g) { g = []; groups.set(k, g); }
    g.push(h);
  }

  const sortedKeys = [...groups.keys()].sort((a, b) => a - b);
  const out: Hole[] = [];
  let from = start;
  for (const k of sortedKeys) {
    const toured = nearestNeighbour(groups.get(k)!, from);
    out.push(...toured);
    if (toured.length) from = toured[toured.length - 1]!;
  }
  return out;
}

/** Total point-to-point travel of an ordered hole list, from `start`. */
export function travelLength(holes: Hole[], start: Point = { x: 0, y: 0 }): number {
  let total = 0;
  let cur = start;
  for (const h of holes) { total += dist(cur, h); cur = h; }
  return total;
}
