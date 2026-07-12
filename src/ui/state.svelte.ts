import type { DxfDocument, Entity, Point } from '../dxf/types.js';
import { parseDxf } from '../dxf/parse.js';
import { plan, type Plan } from '../core/pipeline.js';
import { datumOrigin, type Datum, type Corner } from '../core/datum.js';
import { drillingSheet } from '../core/sheet.js';
import { programText } from '../core/emit.js';
import { detectHoles, diameters } from '../core/holes.js';
import type { PositioningLine, Program } from '../core/program.js';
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
  datumKind = $state<'origin' | 'corner' | 'hole' | 'point'>('origin');
  datumCorner = $state<Corner>('bottom-left');
  datumHoleId = $state<string | null>(null);
  datumX = $state<string>('0');
  datumY = $state<string>('0');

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
  selectedContourId = $state<string | null>(null);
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

  get datum(): Datum {
    switch (this.datumKind) {
      case 'corner': return { kind: 'corner', corner: this.datumCorner };
      case 'hole': return this.datumHoleId ? { kind: 'hole', holeId: this.datumHoleId } : { kind: 'origin' };
      case 'point': return { kind: 'point', at: { x: num(this.datumX), y: num(this.datumY) } };
      default: return { kind: 'origin' };
    }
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
      ...c, verts: c.verts.map((v) => ({ x: v.x - o.x, y: v.y - o.y })),
    }));
  }
  get viewContours(): Contour[] { return this.contours; }

  get millWarnings(): string[] {
    const c = this.contours.find((x) => x.id === this.selectedContourId);
    if (!c) return [];
    return contourToLines(c, { side: this.millSide, direction: this.millDirection }).warnings;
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

  pickContour(id: string) {
    const c = this.contours.find((x) => x.id === id);
    if (!c) return;
    this.selectedContourId = id;
    const { lines } = contourToLines(c, { side: this.millSide, direction: this.millDirection, startIndex: 0 });
    this.millLines = lines;
  }
  setMillSide(s: MillSide) { this.millSide = s; if (this.selectedContourId) this.pickContour(this.selectedContourId); }
  setMillDirection(d: 'forward' | 'reverse') { this.millDirection = d; if (this.selectedContourId) this.pickContour(this.selectedContourId); }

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
