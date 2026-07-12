import type { DxfDocument, Entity, Point } from '../dxf/types.js';
import { parseDxf } from '../dxf/parse.js';
import { plan, type Plan } from '../core/pipeline.js';
import { datumOrigin, type Datum, type Corner } from '../core/datum.js';
import { drillingSheet } from '../core/sheet.js';
import { programText } from '../core/emit.js';
import { detectHoles, diameters } from '../core/holes.js';
import type { PositioningLine, Program } from '../core/program.js';
import { lineIntersection } from '../core/geometry.js';
import {
  detectContours, contourToLines, buildMillingProgram, millingSheet,
  type Contour, type MillSide,
} from '../core/milling.js';

/** Central reactive app state: the loaded DXF, all option controls, and derived
 *  outputs (the plan, program text, sheet). Reads flow from the pure core. */
class AppState {
  filename = $state<string | null>(null);
  doc = $state<DxfDocument | null>(null);
  error = $state<string | null>(null);

  // detection
  layers = $state('');
  minDia = $state<string>('');
  maxDia = $state<string>('');
  includePoints = $state(false);

  // datum
  datumKind = $state<'origin' | 'corner' | 'hole' | 'point' | 'lines'>('origin');
  datumCorner = $state<Corner>('bottom-left');
  datumHoleId = $state<string | null>(null);
  datumX = $state<string>('0');
  datumY = $state<string>('0');
  datumLineIds = $state<string[]>([]);

  // ordering
  groupByDiameter = $state(false);

  // build
  incremental = $state(false);
  programNumber = $state<string>('0');
  axis3 = $state(false);
  depth = $state<string>('-5');

  // milling
  mode = $state<'drill' | 'mill'>('drill');
  millSide = $state<MillSide>('inside');
  millDirection = $state<'forward' | 'reverse'>('forward');
  selectedContourIds = $state<string[]>([]);
  plungeZ = $state<string>('');
  retractZ = $state<string>('');
  millLines = $state<PositioningLine[]>([]);

  loadDxf(name: string, text: string) {
    try {
      this.doc = parseDxf(name, text);
      this.filename = name;
      this.error = null;
      this.datumHoleId = null;
      if (this.datumKind === 'hole') this.datumKind = 'origin';
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
      this.doc = null;
    }
  }

  pickDatumHole(id: string) {
    this.datumHoleId = id;
    this.datumKind = 'hole';
  }

  pickDatumLine(id: string) {
    const cur = this.datumLineIds;
    if (cur.includes(id)) { this.datumLineIds = cur.filter((x) => x !== id); return; }
    this.datumLineIds = [...cur, id].slice(-2); // keep last two
  }

  get datum(): Datum {
    switch (this.datumKind) {
      case 'corner': return { kind: 'corner', corner: this.datumCorner };
      case 'hole': return this.datumHoleId ? { kind: 'hole', holeId: this.datumHoleId } : { kind: 'origin' };
      case 'point': return { kind: 'point', at: { x: num(this.datumX), y: num(this.datumY) } };
      case 'lines': { const p = this.lineIntersectionPoint; return p ? { kind: 'point', at: p } : { kind: 'origin' }; }
      default: return { kind: 'origin' };
    }
  }

  /** Straight edges (LINE + non-bulged polyline segments) in a given frame. */
  private edgesIn(shift: Point): { id: string; a: Point; b: Point }[] {
    if (!this.doc) return [];
    const s = (p: Point): Point => ({ x: p.x - shift.x, y: p.y - shift.y });
    const out: { id: string; a: Point; b: Point }[] = [];
    for (const e of this.doc.entities) {
      if (e.type === 'LINE') out.push({ id: e.id, a: s(e.start), b: s(e.end) });
      else if (e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') {
        const vs = e.vertices, m = vs.length;
        const upto = e.closed ? m : m - 1;
        for (let i = 0; i < upto; i++) {
          if (vs[i]!.bulge) continue; // arc segment — not a straight edge
          out.push({ id: `${e.id}#${i}`, a: s(vs[i]!), b: s(vs[(i + 1) % m]!) });
        }
      }
    }
    return out;
  }
  /** Straight edges in the DXF frame (for intersection math). */
  get edgesRaw() { return this.edgesIn({ x: 0, y: 0 }); }
  /** Straight edges in the datum frame (for the viewer). */
  get edges() { return this.edgesIn(this.datumRefPoint); }
  /** The intersection of the two picked datum-lines edges, in DXF coords. */
  get lineIntersectionPoint(): Point | null {
    if (this.datumLineIds.length < 2) return null;
    const es = this.edgesRaw;
    const e1 = es.find((e) => e.id === this.datumLineIds[0]);
    const e2 = es.find((e) => e.id === this.datumLineIds[1]);
    if (!e1 || !e2) return null;
    return lineIntersection(e1.a, e1.b, e2.a, e2.b);
  }

  get plan(): Plan | null {
    if (!this.doc) return null;
    try {
      return plan(this.doc, {
        detect: {
          layers: this.layers.trim() ? this.layers.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
          minDia: this.minDia.trim() ? num(this.minDia) : undefined,
          maxDia: this.maxDia.trim() ? num(this.maxDia) : undefined,
          includePoints: this.includePoints,
        },
        datum: this.datum,
        order: { groupByDiameter: this.groupByDiameter },
        build: {
          incremental: this.incremental,
          startNumber: Math.trunc(num(this.programNumber)),
          emitZ: this.axis3,
          zValue: num(this.depth),
        },
      });
    } catch {
      return null;
    }
  }

  get diameters(): number[] {
    const p = this.plan;
    return p ? diameters(p.holes) : [];
  }

  get programsText(): string {
    const p = this.plan;
    if (!p) return '';
    return p.programs.map((pr) => programText(pr)).join('\n');
  }

  get sheet(): string {
    const p = this.plan;
    if (!p) return '';
    return drillingSheet(p.holes, { title: this.filename ?? 'program', datum: p.datumDescription });
  }

  /** Resolve the datum reference point in DXF coords (0,0 on failure). */
  get datumRefPoint(): Point {
    if (!this.doc) return { x: 0, y: 0 };
    try {
      const raw = detectHoles(this.doc, {});
      return datumOrigin(this.datum, raw, this.doc.bounds);
    } catch {
      return { x: 0, y: 0 };
    }
  }

  /** Short human datum description, shared by drill and mill panels. */
  get datumDesc(): string {
    switch (this.datumKind) {
      case 'corner': return `${this.datumCorner} of bounding box`;
      case 'hole': return this.datumHoleId ? `hole ${this.datumHoleId}` : 'DXF origin (0,0)';
      case 'point': return `point (${this.datumX}, ${this.datumY})`;
      case 'lines': {
        const p = this.lineIntersectionPoint;
        return p ? `edge intersection (${p.x.toFixed(2)}, ${p.y.toFixed(2)})` : 'two-line intersection (pick 2 edges)';
      }
      default: return 'DXF origin (0,0)';
    }
  }

  /** DXF entities shifted into the datum frame, for the viewer backdrop. */
  get viewEntities(): Entity[] {
    if (!this.doc) return [];
    const o = this.datumRefPoint;
    const sp = (p: Point): Point => ({ x: p.x - o.x, y: p.y - o.y });
    return this.doc.entities.map((e) => {
      switch (e.type) {
        case 'LINE': return { ...e, start: sp(e.start), end: sp(e.end) };
        case 'ARC':
        case 'CIRCLE': return { ...e, center: sp(e.center) };
        case 'LWPOLYLINE':
        case 'POLYLINE': return { ...e, vertices: e.vertices.map((v) => ({ ...v, ...sp(v) })) };
      }
    });
  }

  /** Detected contours, shifted into the datum frame (for viewer + picking). */
  get contours(): Contour[] {
    if (!this.doc) return [];
    const o = this.datumRefPoint;
    return detectContours(this.doc, {}).contours.map((c) => ({
      ...c, verts: c.verts.map((v) => ({ ...v, x: v.x - o.x, y: v.y - o.y })),
    }));
  }
  get viewContours(): Contour[] { return this.contours; }

  /** Current mill options (side/direction/plunge/retract), shared by pick + warnings. */
  private millOpts() {
    return {
      side: this.millSide, direction: this.millDirection,
      ...(this.plungeZ.trim() ? { plungeZ: num(this.plungeZ) } : {}),
      ...(this.retractZ.trim() ? { retractZ: num(this.retractZ) } : {}),
    } as const;
  }

  get millWarnings(): string[] {
    const out: string[] = [];
    for (const id of this.selectedContourIds) {
      const c = this.contours.find((x) => x.id === id);
      if (c) out.push(...contourToLines(c, { ...this.millOpts() }).warnings);
    }
    return [...new Set(out)];
  }
  get millPrograms(): Program[] {
    return buildMillingProgram(this.millLines, { startNumber: Math.trunc(num(this.programNumber)) });
  }
  get millProgramsText(): string {
    return this.millPrograms.map((p) => programText(p)).join('\n');
  }
  get millSheetText(): string {
    return millingSheet(this.millLines, { title: this.filename ?? 'program', datum: this.datumDesc, side: this.millSide });
  }

  /** Mode-aware outputs used by the output panel, export and serial upload. */
  get activePrograms(): Program[] {
    return this.mode === 'mill' ? this.millPrograms : (this.plan?.programs ?? []);
  }
  get activeProgramsText(): string {
    return this.mode === 'mill' ? this.millProgramsText : this.programsText;
  }
  get activeSheet(): string {
    return this.mode === 'mill' ? this.millSheetText : this.sheet;
  }

  /** Additive: append this contour's rows to the program (multi-pocket). */
  pickContour(id: string) {
    const c = this.contours.find((x) => x.id === id);
    if (!c) return;
    const { lines } = contourToLines(c, { ...this.millOpts(), startIndex: 0 });
    this.millLines = [...this.millLines, ...lines];
    if (!this.selectedContourIds.includes(id)) this.selectedContourIds = [...this.selectedContourIds, id];
  }
  clearMill() { this.millLines = []; this.selectedContourIds = []; }
  setMillSide(s: MillSide) { this.millSide = s; }
  setMillDirection(d: 'forward' | 'reverse') { this.millDirection = d; }

  addMillLine() {
    this.millLines = [...this.millLines, { kind: 'pos', axis: 'X', value: 0, incremental: false, comp: 'R0' }];
  }
  deleteMillLine(i: number) { this.millLines = this.millLines.filter((_, k) => k !== i); }
  moveMillLine(i: number, dir: -1 | 1) {
    const j = i + dir;
    if (j < 0 || j >= this.millLines.length) return;
    const next = [...this.millLines];
    [next[i], next[j]] = [next[j]!, next[i]!];
    this.millLines = next;
  }
}

function num(s: string): number {
  const v = Number(s);
  return Number.isFinite(v) ? v : 0;
}

export const app = new AppState();
