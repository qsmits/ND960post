import type { Hole } from './holes.js';

export type Axis = 'X' | 'Y' | 'Z';
export type Comp = 'R0' | 'R+' | 'R-';
export type Units = 'MM' | 'INCH';

/** A positioning block: drive `axis` to `value` (absolute or incremental),
 *  with radius compensation `comp` (null for Z, which has no comp field). */
export type PositioningLine = {
  kind: 'pos';
  axis: Axis;
  value: number;
  incremental: boolean;
  comp: Comp | null;
};
/** An empty program slot. The ND960 serialises unused lines as `STOP`. */
export type StopLine = { kind: 'stop' };
export type ProgramLine = PositioningLine | StopLine;

/** One ND960 program. `lines` holds only real content lines (1..N); BEGIN,
 *  END and any STOP padding are added at emit time. The store is a fixed
 *  99-line table, so a program carries at most MAX_LINES content lines. */
export type Program = {
  number: number;
  units: Units;
  lines: ProgramLine[];
};

/** ND960 program table size (content lines 1..99; BEGIN=0, END=100 when padded). */
export const MAX_LINES = 99;

export type BuildOptions = {
  /** Radius compensation for X/Y lines. Default R0 (none) — right for drilling. */
  comp?: Comp;
  /** Emit incremental (chain) dimensions instead of absolute. Default absolute. */
  incremental?: boolean;
  /** First program number to assign. Default 1. */
  startNumber?: number;
  units?: Units;
  /** Also emit a Z line per hole (rarely wanted on a manual quill). Default false. */
  emitZ?: boolean;
  /** Z target value when emitZ is set. Default 0. */
  zValue?: number;
};

/** Lines produced per hole under the given options. */
function linesPerHole(o: Required<Pick<BuildOptions, 'emitZ'>>): number {
  return o.emitZ ? 3 : 2;
}

/**
 * Build one or more ND960 programs from ordered holes. Each hole becomes an X
 * block and a Y block (absolute, R0 by default) — the operator cranks each axis
 * to display zero. Because the store holds 99 lines, hole lists longer than
 * ~49 holes are split into consecutively-numbered programs, never splitting a
 * single hole's blocks across two programs.
 */
export function buildPrograms(holes: Hole[], opts: BuildOptions = {}): Program[] {
  const comp: Comp = opts.comp ?? 'R0';
  const incremental = opts.incremental ?? false;
  const units: Units = opts.units ?? 'MM';
  const emitZ = opts.emitZ ?? false;
  const zValue = opts.zValue ?? 0;
  const startNumber = opts.startNumber ?? 1;
  const per = linesPerHole({ emitZ });
  const holesPerProgram = Math.floor(MAX_LINES / per);

  const programs: Program[] = [];
  for (let i = 0; i < holes.length; i += holesPerProgram) {
    const chunk = holes.slice(i, i + holesPerProgram);
    const lines: ProgramLine[] = [];
    for (const h of chunk) {
      lines.push({ kind: 'pos', axis: 'X', value: h.x, incremental, comp });
      lines.push({ kind: 'pos', axis: 'Y', value: h.y, incremental, comp });
      if (emitZ) lines.push({ kind: 'pos', axis: 'Z', value: zValue, incremental, comp: null });
    }
    programs.push({ number: startNumber + programs.length, units, lines });
  }
  if (programs.length === 0) {
    programs.push({ number: startNumber, units, lines: [] });
  }
  return programs;
}
