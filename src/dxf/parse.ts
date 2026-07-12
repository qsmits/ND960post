import DxfParserImport from 'dxf-parser';
import type { DxfDocument, Entity, Point, Bounds, PolylineVertex, PointMarker } from './types.js';

// dxf-parser is CommonJS; normalise the default export to a constructable class
// under NodeNext ESM. parseSync returns an untyped structure we validate below.
const DxfParser = DxfParserImport as unknown as { new (): { parseSync(text: string): unknown } };
import { tessellateSpline, tessellatePeriodicSpline, tessellateEllipse } from './tessellate.js';

const SUPPORTED = new Set([
  'LINE', 'ARC', 'CIRCLE', 'LWPOLYLINE', 'POLYLINE',
  'SPLINE', 'ELLIPSE', 'INSERT',
]);

// dxf-parser returns entities with various shapes depending on type; rather
// than fight its types we accept a permissive shape and validate at use-sites.
type RawEntity = {
  type: string;
  layer?: string;
  handle?: string | number;
  vertices?: { x: number; y: number; bulge?: number }[];
  start?: { x: number; y: number };
  end?: { x: number; y: number };
  center?: { x: number; y: number };
  radius?: number;
  startAngle?: number;
  endAngle?: number;
  shape?: boolean;
  closed?: boolean;
  periodic?: boolean;
  rational?: boolean;
  controlPoints?: { x: number; y: number }[];
  knotValues?: number[];
  degreeOfSplineCurve?: number;
  majorAxisEndPoint?: { x: number; y: number };
  axisRatio?: number;
  name?: string;
  position?: { x: number; y: number };
  rotation?: number;
  xScale?: number;
  yScale?: number;
  columnCount?: number;
  rowCount?: number;
  columnSpacing?: number;
  rowSpacing?: number;
  extrusionDirectionX?: number;
  extrusionDirectionY?: number;
  extrusionDirectionZ?: number;
  extrusionDirection?: { x?: number; y?: number; z?: number };
};

type RawBlock = {
  name: string;
  entities: RawEntity[];
  position?: { x: number; y: number };
};

// $INSUNITS → scale factor (to millimetres)
const INSUNITS_SCALE: Record<number, number> = {
  1: 25.4, 2: 304.8, 4: 1, 5: 10, 6: 1000, 7: 1000000,
  8: 2.54e-5, 9: 25.4e-3, 10: 1e-7, 11: 1e-6, 12: 1e-3,
  13: 100, 14: 10000, 15: 1e5, 16: 1e12, 17: 1.496e11,
  18: 9.461e15, 19: 3.086e16,
};
const INSUNITS_NAME: Record<number, string> = {
  0: 'unitless', 1: 'inch', 2: 'foot', 4: 'mm', 5: 'cm', 6: 'm',
};

function getUnitScale(insunits: number | undefined): { scale: number; name: string | undefined } {
  if (insunits == null || insunits === 0) return { scale: 1, name: undefined };
  const scale = INSUNITS_SCALE[insunits] ?? 1;
  const name = INSUNITS_NAME[insunits] ?? `insunits-${insunits}`;
  return { scale, name };
}

function extrusionZ(re: RawEntity): number {
  if (re.extrusionDirectionZ != null) return re.extrusionDirectionZ;
  if (re.extrusionDirection?.z != null) return re.extrusionDirection.z;
  return 1;
}
function extrusionX(re: RawEntity): number {
  if (re.extrusionDirectionX != null) return re.extrusionDirectionX;
  if (re.extrusionDirection?.x != null) return re.extrusionDirection.x;
  return 0;
}
function extrusionY(re: RawEntity): number {
  if (re.extrusionDirectionY != null) return re.extrusionDirectionY;
  if (re.extrusionDirection?.y != null) return re.extrusionDirection.y;
  return 0;
}
function ocsIsNonZ(re: RawEntity): boolean {
  const ez = extrusionZ(re), ex = extrusionX(re), ey = extrusionY(re);
  if (Math.abs(ez - 1) < 1e-9 && Math.abs(ex) < 1e-9 && Math.abs(ey) < 1e-9) return false;
  if (Math.abs(Math.abs(ez) - 1) < 1e-6 && Math.abs(ex) < 1e-6 && Math.abs(ey) < 1e-6) return false;
  return true;
}
function ocsIsNegZ(re: RawEntity): boolean {
  const ez = extrusionZ(re), ex = extrusionX(re), ey = extrusionY(re);
  return Math.abs(ez + 1) < 1e-6 && Math.abs(ex) < 1e-6 && Math.abs(ey) < 1e-6;
}
function mirrorAngle(a: number): number {
  let r = -a;
  while (r < 0) r += 2 * Math.PI;
  while (r >= 2 * Math.PI) r -= 2 * Math.PI;
  return r;
}
function mirrorX(p: { x: number; y: number }): { x: number; y: number } {
  return { x: -p.x, y: p.y };
}

function applyOcsMirror(re: RawEntity): RawEntity {
  const out: RawEntity = { ...re };
  switch (re.type) {
    case 'LINE': {
      if (re.start) out.start = mirrorX(re.start);
      if (re.end) out.end = mirrorX(re.end);
      if (re.vertices) out.vertices = re.vertices.map((v) => ({ ...v, x: -v.x }));
      break;
    }
    case 'ARC': {
      if (re.center) out.center = mirrorX(re.center);
      const sa = re.startAngle ?? 0, ea = re.endAngle ?? 0;
      out.startAngle = mirrorAngle(ea);
      out.endAngle = mirrorAngle(sa);
      break;
    }
    case 'CIRCLE': {
      if (re.center) out.center = mirrorX(re.center);
      break;
    }
    case 'LWPOLYLINE':
    case 'POLYLINE': {
      out.vertices = (re.vertices ?? []).map((v) => ({
        ...v, x: -v.x, ...(v.bulge != null ? { bulge: -v.bulge } : {}),
      }));
      break;
    }
    case 'ELLIPSE': {
      if (re.center) out.center = mirrorX(re.center);
      if (re.majorAxisEndPoint) out.majorAxisEndPoint = mirrorX(re.majorAxisEndPoint);
      const sa = re.startAngle ?? 0, ea = re.endAngle ?? 2 * Math.PI;
      out.startAngle = mirrorAngle(ea);
      out.endAngle = mirrorAngle(sa);
      break;
    }
    case 'INSERT': {
      if (re.position) out.position = mirrorX(re.position);
      break;
    }
  }
  return out;
}

function transformEntity(
  e: RawEntity,
  xform: (p: { x: number; y: number }) => { x: number; y: number },
  rotRad: number, sx: number, sy: number,
): RawEntity {
  const handedness = Math.sign(sx * sy);
  switch (e.type) {
    case 'LINE': {
      const out: RawEntity = { ...e };
      const s = e.start ?? e.vertices?.[0];
      const en = e.end ?? e.vertices?.[1];
      if (s) out.start = xform(s);
      if (en) out.end = xform(en);
      if (e.vertices && e.vertices.length >= 2) {
        out.vertices = e.vertices.map((v) => ({ ...v, ...xform(v) }));
      }
      return out;
    }
    case 'ARC': {
      const out: RawEntity = { ...e };
      if (e.center) out.center = xform(e.center);
      if (e.radius != null) out.radius = Math.abs(e.radius * sx);
      if (e.startAngle != null && e.endAngle != null) {
        if (handedness >= 0) {
          out.startAngle = e.startAngle + rotRad;
          out.endAngle = e.endAngle + rotRad;
        } else {
          const cos = Math.cos(rotRad), sin = Math.sin(rotRad);
          const angXform = (angle: number) => {
            const lx = Math.cos(angle) * sx;
            const ly = Math.sin(angle) * sy;
            return Math.atan2(lx * sin + ly * cos, lx * cos - ly * sin);
          };
          out.startAngle = angXform(e.endAngle);
          out.endAngle = angXform(e.startAngle);
        }
      }
      return out;
    }
    case 'CIRCLE': {
      const out: RawEntity = { ...e };
      if (e.center) out.center = xform(e.center);
      if (e.radius != null) out.radius = Math.abs(e.radius * sx);
      return out;
    }
    case 'LWPOLYLINE':
    case 'POLYLINE': {
      const out: RawEntity = { ...e };
      out.vertices = (e.vertices ?? []).map((v) => {
        const p = xform(v);
        const newBulge = v.bulge != null ? v.bulge * handedness : undefined;
        return { x: p.x, y: p.y, ...(newBulge != null && newBulge !== 0 ? { bulge: newBulge } : {}) };
      });
      return out;
    }
    case 'SPLINE': {
      const out: RawEntity = { ...e };
      out.controlPoints = (e.controlPoints ?? []).map((p) => xform(p));
      return out;
    }
    case 'ELLIPSE': {
      const out: RawEntity = { ...e };
      if (e.center) out.center = xform(e.center);
      if (e.majorAxisEndPoint) {
        const cos = Math.cos(rotRad), sin = Math.sin(rotRad);
        const mx = e.majorAxisEndPoint.x * sx;
        const my = e.majorAxisEndPoint.y * sy;
        out.majorAxisEndPoint = { x: mx * cos - my * sin, y: mx * sin + my * cos };
      }
      return out;
    }
    case 'POINT': {
      const out: RawEntity = { ...e };
      if (e.position) out.position = xform(e.position);
      return out;
    }
    default:
      return { ...e };
  }
}

export function parseDxf(filename: string, text: string): DxfDocument {
  const parser = new DxfParser();
  const raw = parser.parseSync(text) as null | {
    entities?: RawEntity[];
    header?: Record<string, unknown>;
    blocks?: Record<string, RawBlock>;
  };
  if (!raw) throw new Error('failed to parse DXF');

  const entities: Entity[] = [];
  const points: PointMarker[] = [];
  const skippedMap = new Map<string, number>();
  let counter = 0;
  const nextId = (handle?: string | number) => handle != null ? `h${handle}` : `e${++counter}`;
  let ptCounter = 0;
  const nextPtId = (handle?: string | number) => handle != null ? `pt-h${handle}` : `pt-${++ptCounter}`;
  const skip = (type: string) => skippedMap.set(type, (skippedMap.get(type) ?? 0) + 1);

  const rawHeader = (raw as unknown as { header?: Record<string, unknown> }).header ?? {};
  const insunits = typeof rawHeader['$INSUNITS'] === 'number'
    ? rawHeader['$INSUNITS'] as number : undefined;
  const { scale: unitScale, name: unitName } = getUnitScale(insunits);
  const hasUnits = insunits != null && insunits !== 0;
  if (!hasUnits) skip('unknown/missing $INSUNITS (assuming mm)');

  const sc = (v: number) => v * unitScale;
  const scP = (p: { x: number; y: number }) => ({ x: sc(p.x), y: sc(p.y) });

  const blocks = new Map<string, RawBlock>();
  const rawBlocks = (raw as unknown as { blocks?: Record<string, RawBlock> }).blocks;
  if (rawBlocks) {
    for (const [name, b] of Object.entries(rawBlocks)) {
      blocks.set(name.toUpperCase(), { ...b, name });
    }
  }

  function expandInsert(insert: RawEntity, depth = 0): RawEntity[] {
    if (depth > 10) return [];
    if (!insert.name) return [];
    const block = blocks.get(insert.name.toUpperCase());
    if (!block) return [];
    const tx = insert.position?.x ?? 0;
    const ty = insert.position?.y ?? 0;
    const sx = insert.xScale ?? 1;
    const sy = insert.yScale ?? 1;
    const rotRad = ((insert.rotation ?? 0) * Math.PI) / 180;
    const cos = Math.cos(rotRad), sin = Math.sin(rotRad);
    const bx = block.position?.x ?? 0;
    const by = block.position?.y ?? 0;

    function xform(p: { x: number; y: number }): { x: number; y: number } {
      const px = (p.x - bx) * sx;
      const py = (p.y - by) * sy;
      return { x: tx + px * cos - py * sin, y: ty + px * sin + py * cos };
    }

    const colCount = Math.max(1, insert.columnCount ?? 1);
    const rowCount = Math.max(1, insert.rowCount ?? 1);
    const colSpacing = insert.columnSpacing ?? 0;
    const rowSpacing = insert.rowSpacing ?? 0;

    const out: RawEntity[] = [];
    for (let row = 0; row < rowCount; row++) {
      for (let col = 0; col < colCount; col++) {
        const gridDx = col * colSpacing;
        const gridDy = row * rowSpacing;
        for (const e of block.entities) {
          if (e.type === 'INSERT') {
            const nestedInsert: RawEntity = { ...e };
            const np = e.position
              ? { x: e.position.x + gridDx, y: e.position.y + gridDy }
              : { x: gridDx, y: gridDy };
            nestedInsert.position = xform(np);
            nestedInsert.rotation = (e.rotation ?? 0) + (insert.rotation ?? 0);
            nestedInsert.xScale = (e.xScale ?? 1) * sx;
            nestedInsert.yScale = (e.yScale ?? 1) * sy;
            out.push(...expandInsert(nestedInsert, depth + 1));
            continue;
          }
          let entity = e;
          if (gridDx !== 0 || gridDy !== 0) entity = shiftEntity(e, gridDx, gridDy);
          out.push(transformEntity(entity, xform, rotRad, sx, sy));
        }
      }
    }
    return out;
  }

  function shiftEntity(e: RawEntity, dx: number, dy: number): RawEntity {
    const out: RawEntity = { ...e };
    const shift = (p: { x: number; y: number }) => ({ x: p.x + dx, y: p.y + dy });
    switch (e.type) {
      case 'LINE':
        if (e.start) out.start = shift(e.start);
        if (e.end) out.end = shift(e.end);
        if (e.vertices) out.vertices = e.vertices.map((v) => ({ ...v, ...shift(v) }));
        break;
      case 'ARC':
      case 'CIRCLE':
        if (e.center) out.center = shift(e.center);
        break;
      case 'LWPOLYLINE':
      case 'POLYLINE':
        if (e.vertices) out.vertices = e.vertices.map((v) => ({ ...v, ...shift(v) }));
        break;
      case 'ELLIPSE':
        if (e.center) out.center = shift(e.center);
        break;
      case 'SPLINE':
        if (e.controlPoints) out.controlPoints = e.controlPoints.map(shift);
        break;
      case 'POINT':
        if (e.position) out.position = shift(e.position);
        break;
    }
    return out;
  }

  const rawEntities = (raw.entities ?? []).flatMap((re) =>
    re.type === 'INSERT' ? expandInsert(re) : [re]
  );

  for (const re of rawEntities) {
    if (re.type === 'POINT') {
      const p = re.position ?? re.center;
      if (!p) continue;
      points.push({ id: nextPtId(re.handle), layer: re.layer ?? '0', position: scP(p) });
      continue;
    }
    if (!SUPPORTED.has(re.type)) { skip(re.type); continue; }
    if (ocsIsNonZ(re)) { skip(`OCS-non-Z-skipped (${re.type})`); continue; }

    const entity = ocsIsNegZ(re) ? applyOcsMirror(re) : re;
    const layer = entity.layer ?? '0';
    const id = nextId(entity.handle);
    switch (entity.type) {
      case 'LINE': {
        let s = entity.start;
        let e = entity.end;
        if (!s || !e) {
          const v = entity.vertices ?? [];
          if (v.length < 2) { skip('LINE (too few vertices)'); continue; }
          s = v[0]; e = v[1];
        }
        entities.push({ id, type: 'LINE', layer, start: scP(s!), end: scP(e!) });
        break;
      }
      case 'ARC': {
        if (!entity.center) { skip('ARC (missing center)'); continue; }
        if (entity.radius == null) { skip('ARC (missing radius)'); continue; }
        if (entity.startAngle == null || entity.endAngle == null) {
          skip('ARC (missing start/end angle)'); continue;
        }
        entities.push({
          id, type: 'ARC', layer, center: scP(entity.center),
          radius: Math.abs(entity.radius) * unitScale,
          startAngle: entity.startAngle, endAngle: entity.endAngle,
        });
        break;
      }
      case 'CIRCLE': {
        if (!entity.center) { skip('CIRCLE (missing center)'); continue; }
        if (entity.radius == null) { skip('CIRCLE (missing radius)'); continue; }
        entities.push({
          id, type: 'CIRCLE', layer, center: scP(entity.center),
          radius: Math.abs(entity.radius) * unitScale,
        });
        break;
      }
      case 'LWPOLYLINE':
      case 'POLYLINE': {
        const rawVerts = entity.vertices ?? [];
        const verts: PolylineVertex[] = rawVerts.map((v) => ({
          x: sc(v.x), y: sc(v.y),
          ...(v.bulge != null && v.bulge !== 0 ? { bulge: v.bulge } : {}),
        }));
        const declaredClosed = !!(entity.shape ?? entity.closed);
        let closed: boolean;
        if (declaredClosed && verts.length === 2) {
          closed = verts.some((v) => v.bulge != null && v.bulge !== 0);
        } else {
          closed = declaredClosed && verts.length >= 3;
        }
        entities.push({
          id, type: entity.type as 'LWPOLYLINE' | 'POLYLINE', layer,
          vertices: verts, closed,
        });
        break;
      }
      case 'SPLINE': {
        const cps = entity.controlPoints ?? [];
        const knots = entity.knotValues ?? [];
        const degree = entity.degreeOfSplineCurve ?? 3;
        if (entity.rational) skip('SPLINE (rational — approximate tessellation)');
        if (cps.length < 2) { skip('SPLINE (controlPoints < 2)'); continue; }

        const scaledCps = cps.map((p) => ({ x: sc(p.x), y: sc(p.y) }));
        let workCps: { x: number; y: number }[];
        let workKnots = knots;
        let splineClosed = false;
        let isPeriodic = false;
        if (entity.closed || entity.periodic) {
          splineClosed = true;
          isPeriodic = true;
          workCps = scaledCps.concat(scaledCps.slice(0, degree));
        } else {
          workCps = scaledCps;
          workKnots = knots;
        }

        const extent = workCps.reduce((maxDist, p, i, arr) => {
          if (i === 0) return maxDist;
          return Math.max(maxDist, Math.hypot(p.x - arr[i - 1]!.x, p.y - arr[i - 1]!.y));
        }, 0);
        const totalLen = workCps.reduce((sum, p, i, arr) => {
          if (i === 0) return sum;
          return sum + Math.hypot(p.x - arr[i - 1]!.x, p.y - arr[i - 1]!.y);
        }, 0);
        const R = extent || totalLen / (workCps.length - 1) || 1;
        const sagTarget = 0.002;
        const thetaPerSeg = Math.sqrt(8 * sagTarget / R);
        const baseSegs = Math.min(Math.max(Math.ceil(Math.PI * 2 / thetaPerSeg), 32), 4096);
        const segments = Math.max(baseSegs, workCps.length * 8);

        let samples: { x: number; y: number }[] | null;
        if (isPeriodic) {
          samples = tessellatePeriodicSpline(workCps, degree, segments);
        } else {
          samples = tessellateSpline(workCps, workKnots, degree, segments);
        }
        if (samples === null) { skip('SPLINE (malformed)'); continue; }

        entities.push({
          id, type: 'LWPOLYLINE', layer,
          vertices: samples.map((p) => ({ x: p.x, y: p.y })),
          closed: splineClosed,
        });
        break;
      }
      case 'ELLIPSE': {
        if (!entity.center || !entity.majorAxisEndPoint) {
          skip('ELLIPSE (missing center or major axis)'); continue;
        }
        const ratio = entity.axisRatio ?? 1;
        const sp = entity.startAngle ?? 0;
        const ep = entity.endAngle ?? 2 * Math.PI;
        const scaledCenter = scP(entity.center);
        const scaledMajorEnd = scP(entity.majorAxisEndPoint);
        const { points: samples, isClosed } = tessellateEllipse(
          scaledCenter, scaledMajorEnd, ratio, sp, ep,
        );
        entities.push({
          id, type: 'LWPOLYLINE', layer,
          vertices: samples.map((p) => ({ x: p.x, y: p.y })),
          closed: isClosed,
        });
        break;
      }
      case 'INSERT':
        skip('INSERT (unknown block)');
        break;
    }
  }

  return {
    filename,
    entities,
    bounds: computeBounds(entities),
    skipped: [...skippedMap.entries()].map(([type, count]) => ({ type, count })),
    points,
    units: unitName,
  };
}

function computeBounds(entities: Entity[]): Bounds {
  if (entities.length === 0) return { min: { x: 0, y: 0 }, max: { x: 0, y: 0 } };
  let minX = +Infinity, minY = +Infinity, maxX = -Infinity, maxY = -Infinity;
  const expand = (p: Point) => {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  };
  for (const e of entities) {
    switch (e.type) {
      case 'LINE': expand(e.start); expand(e.end); break;
      case 'ARC':
      case 'CIRCLE':
        expand({ x: e.center.x - e.radius, y: e.center.y - e.radius });
        expand({ x: e.center.x + e.radius, y: e.center.y + e.radius });
        break;
      case 'LWPOLYLINE':
      case 'POLYLINE':
        for (const v of e.vertices) expand(v);
        break;
    }
  }
  return { min: { x: minX, y: minY }, max: { x: maxX, y: maxY } };
}
