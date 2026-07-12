import type { DxfDocument } from '../dxf/types.js';
import { parseDxf } from '../dxf/parse.js';
import { plan, type Plan } from '../core/pipeline.js';
import type { Datum, Corner } from '../core/datum.js';
import { drillingSheet } from '../core/sheet.js';
import { programText } from '../core/emit.js';
import { diameters } from '../core/holes.js';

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
}

function num(s: string): number {
  const v = Number(s);
  return Number.isFinite(v) ? v : 0;
}

export const app = new AppState();
