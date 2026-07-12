import type { DxfDocument, Point } from '../dxf/types.js';
import type { Comp, PositioningLine, Program, Units } from './program.js';
import { MAX_LINES } from './program.js';

/** A polyline vertex; `bulge` (tan ¼ included angle) makes the edge to the NEXT vertex an arc. */
export type MillVertex = { x: number; y: number; bulge?: number };
/** A closed contour to mill: ordered vertices, implicit close (last→first). */
export type Contour = { id: string; verts: MillVertex[]; closed: boolean };

/** Which side of the contour the cutter runs. `on-line` = no comp (R0). */
export type MillSide = 'inside' | 'outside' | 'on-line';

const TOL = 1e-4;
const near = (a: Point, b: Point, tol = TOL): boolean => Math.hypot(a.x - b.x, a.y - b.y) <= tol;

/**
 * Find closed contours in a DXF: closed LWPOLYLINE/POLYLINE entities, plus loops
 * assembled from separate LINE segments by greedy endpoint matching. Rectilinear
 * filtering happens later (in contourToLines); detection returns any closed loop.
 */
export function detectContours(
  doc: DxfDocument,
  opts: { layers?: string[] } = {},
): { contours: Contour[]; warnings: string[] } {
  const warnings: string[] = [];
  const layerOk = (layer: string): boolean =>
    !opts.layers?.length || opts.layers.some((l) => l.toLowerCase() === layer.toLowerCase());
  const contours: Contour[] = [];
  let n = 0;

  // 1. Closed polylines.
  for (const e of doc.entities) {
    if ((e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') && e.closed && layerOk(e.layer) && e.vertices.length >= 3) {
      contours.push({ id: `c${++n}`, verts: e.vertices.map((v) => ({ x: v.x, y: v.y, ...(v.bulge ? { bulge: v.bulge } : {}) })), closed: true });
    }
  }

  // 2. Loops assembled from separate LINE segments.
  const segs = doc.entities
    .filter((e): e is Extract<typeof e, { type: 'LINE' }> => e.type === 'LINE' && layerOk(e.layer))
    .map((e) => ({ a: e.start, b: e.end }));
  const used = new Array(segs.length).fill(false);
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const chain: Point[] = [segs[i]!.a, segs[i]!.b];
    let extended = true;
    while (extended) {
      extended = false;
      const tail = chain[chain.length - 1]!;
      for (let j = 0; j < segs.length; j++) {
        if (used[j]) continue;
        if (near(segs[j]!.a, tail)) { chain.push(segs[j]!.b); used[j] = true; extended = true; break; }
        if (near(segs[j]!.b, tail)) { chain.push(segs[j]!.a); used[j] = true; extended = true; break; }
      }
    }
    if (chain.length >= 4 && near(chain[chain.length - 1]!, chain[0]!)) {
      chain.pop(); // drop the duplicate closing vertex
      contours.push({ id: `c${++n}`, verts: chain, closed: true });
    }
  }

  if (contours.length === 0) warnings.push('no closed contour found');
  return { contours, warnings };
}

/** Signed area (>0 ⇒ CCW). Used to derive true outward normals. */
function signedArea(verts: { x: number; y: number }[]): number {
  let a = 0;
  for (let i = 0; i < verts.length; i++) {
    const p = verts[i]!, q = verts[(i + 1) % verts.length]!;
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

/**
 * Map a face's outward-normal sign (+1/−1 along the face axis) and the cutter
 * side to a radius-comp tag. SINGLE SOURCE OF TRUTH for the R+/R− convention —
 * if a verification cut on the DRO shows it reversed, swap the two return values
 * here and update the pinned test. `inside` puts the tool centre opposite the
 * outward normal; `outside` along it; `on-line` = no comp.
 */
export function compFor(faceOutwardSign: number, side: MillSide): Comp {
  if (side === 'on-line') return 'R0';
  const offsetSign = side === 'inside' ? -faceOutwardSign : faceOutwardSign;
  return offsetSign >= 0 ? 'R+' : 'R-';
}

export type MillOptions = {
  side: MillSide;
  /** Edge index to start the walk from (default 0). */
  startIndex?: number;
  /** `reverse` walks edges in the opposite order — reorders rows only. */
  direction?: 'forward' | 'reverse';
  /** Optional Z plunge before, and retract after, the pocket's XY rows (comp null). */
  plungeZ?: number;
  retractZ?: number;
};

/**
 * Convert a closed rectilinear contour into single-axis positioning lines. Each
 * axis-parallel edge → one absolute row on the perpendicular axis, tagged by
 * compFor(). Non-axis-parallel edges are skipped and reported.
 */
export function contourToLines(
  contour: Contour,
  opts: MillOptions,
): { lines: PositioningLine[]; warnings: string[] } {
  const warnings: string[] = [];
  const v = contour.verts;
  const n = v.length;
  if (n < 3) return { lines: [], warnings: ['contour has fewer than 3 vertices'] };
  const ccw = signedArea(v) > 0;

  // Precompute each PHYSICAL edge (stored order) so its comp is fixed by geometry.
  type Phys = { axis: 'X' | 'Y'; value: number; comp: Comp } | { skip: string };
  const phys: Phys[] = [];
  for (let i = 0; i < n; i++) {
    const a = v[i]!, b = v[(i + 1) % n]!;
    if (a.bulge) { phys.push({ skip: `arc (bulged) edge ${i}` }); continue; }
    const dx = b.x - a.x, dy = b.y - a.y;
    const horizontal = Math.abs(dy) <= TOL && Math.abs(dx) > TOL;
    const vertical = Math.abs(dx) <= TOL && Math.abs(dy) > TOL;
    if (horizontal) {
      const faceOutwardSign = ccw ? -Math.sign(dx) : Math.sign(dx);
      phys.push({ axis: 'Y', value: a.y, comp: compFor(faceOutwardSign, opts.side) });
    } else if (vertical) {
      const faceOutwardSign = ccw ? Math.sign(dy) : -Math.sign(dy);
      phys.push({ axis: 'X', value: a.x, comp: compFor(faceOutwardSign, opts.side) });
    } else {
      phys.push({ skip: `edge ${i} (${a.x.toFixed(3)},${a.y.toFixed(3)})→(${b.x.toFixed(3)},${b.y.toFixed(3)})` });
    }
  }

  const start = (((opts.startIndex ?? 0) % n) + n) % n;
  const rev = opts.direction === 'reverse';
  const lines: PositioningLine[] = [];
  for (let k = 0; k < n; k++) {
    const idx = rev ? (((start - k) % n) + n) % n : (start + k) % n;
    const p = phys[idx]!;
    if ('skip' in p) { warnings.push(`skipped non-axis-parallel ${p.skip}`); continue; }
    lines.push({ kind: 'pos', axis: p.axis, value: p.value, incremental: false, comp: p.comp });
  }
  if (lines.length > 0) {
    if (opts.plungeZ != null) lines.unshift({ kind: 'pos', axis: 'Z', value: opts.plungeZ, incremental: false, comp: null });
    if (opts.retractZ != null) lines.push({ kind: 'pos', axis: 'Z', value: opts.retractZ, incremental: false, comp: null });
  }
  return { lines, warnings };
}

/** Wrap positioning lines into ≤MAX_LINES programs (reuses the drilling split). */
export function buildMillingProgram(
  lines: PositioningLine[],
  opts: { startNumber?: number; units?: Units } = {},
): Program[] {
  const units: Units = opts.units ?? 'MM';
  const startNumber = opts.startNumber ?? 0;
  const programs: Program[] = [];
  for (let i = 0; i < lines.length; i += MAX_LINES) {
    programs.push({ number: startNumber + programs.length, units, lines: lines.slice(i, i + MAX_LINES) });
  }
  if (programs.length === 0) programs.push({ number: startNumber, units, lines: [] });
  return programs;
}

/** A minimal operator sheet: the ordered faces the program positions to. */
export function millingSheet(
  lines: PositioningLine[],
  meta: { title: string; datum: string; side: MillSide },
): string {
  const out: string[] = [];
  out.push(`# Milling program — ${meta.title}`);
  out.push('');
  out.push(`Datum: ${meta.datum}`);
  out.push(`Cutter side: ${meta.side}`);
  out.push(`Set the tool radius on the DRO. Verify R+/- with a test cut before running.`);
  out.push('');
  out.push('| # | Axis | Target | Mode | Comp |');
  out.push('|---|------|--------|------|------|');
  lines.forEach((l, i) => {
    out.push(`| ${i + 1} | ${l.axis} | ${l.value.toFixed(3)} | ${l.incremental ? 'inc' : 'abs'} | ${l.comp ?? ''} |`);
  });
  out.push('');
  out.push(`Total moves: ${lines.length}`);
  return out.join('\n') + '\n';
}
