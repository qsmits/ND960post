import type { DxfDocument } from '../dxf/types.js';
import { detectHoles, type DetectOptions, type Hole } from './holes.js';
import { applyDatum, datumOrigin, type Datum } from './datum.js';
import { orderHoles, type OrderOptions, travelLength } from './order.js';
import { buildPrograms, type BuildOptions, type Program } from './program.js';

export type PlanOptions = {
  detect?: DetectOptions;
  datum?: Datum;
  order?: OrderOptions;
  build?: BuildOptions;
};

export type Plan = {
  /** Holes in datum frame, in drilling order. */
  holes: Hole[];
  programs: Program[];
  datumDescription: string;
  travel: number;
};

function describeDatum(datum: Datum): string {
  switch (datum.kind) {
    case 'origin': return 'DXF origin (0,0)';
    case 'point': return `point (${datum.at.x}, ${datum.at.y})`;
    case 'corner': return `${datum.corner} of bounding box`;
    case 'hole': return `hole ${datum.holeId}`;
  }
}

/** Full DXF → ND960 programs plan, shared by CLI and GUI. */
export function plan(doc: DxfDocument, opts: PlanOptions = {}): Plan {
  const datum: Datum = opts.datum ?? { kind: 'origin' };
  const raw = detectHoles(doc, opts.detect);
  datumOrigin(datum, raw, doc.bounds); // validates hole/corner datum, throws early
  const shifted = applyDatum(raw, datum, doc.bounds);
  const ordered = orderHoles(shifted, { start: { x: 0, y: 0 }, ...opts.order });
  const programs = buildPrograms(ordered, opts.build);
  return {
    holes: ordered,
    programs,
    datumDescription: describeDatum(datum),
    travel: travelLength(ordered),
  };
}
