import { MAX_LINES, type Program, type ProgramLine, type Units } from './program.js';

/** Format a signed value the way the ND960 stores it: explicit sign, fixed
 *  decimals (3 for MM, 4 for INCH), no negative zero. */
export function formatValue(value: number, units: Units): string {
  const places = units === 'INCH' ? 4 : 3;
  // Round first, then choose the sign, so a tiny negative that rounds to zero
  // (e.g. -0.0004) prints "+0.000" rather than "-0.000".
  const rounded = Number(value.toFixed(places));
  const sign = rounded < 0 ? '-' : '+';
  return `${sign}${Math.abs(rounded).toFixed(places)}`;
}

/**
 * Render one program line's text, given its 1-based line number, exactly as the
 * DRO emits it over serial (verified against a hardware capture):
 *   positioning:  `1  X+10.000 R0`   (number, space, abs-flag(' '|'I'), axis,
 *                                      signed value, space, comp; Z has no comp
 *                                      so the trailing field is blank)
 *   empty slot:   `4 STOP`
 */
export function lineText(line: ProgramLine, n: number, units: Units): string {
  if (line.kind === 'stop') return `${n} STOP`;
  const flag = line.incremental ? 'I' : ' ';
  const val = formatValue(line.value, units);
  const comp = line.comp ?? '';
  return `${n} ${flag}${line.axis}${val} ${comp}`;
}

export function beginText(program: Program): string {
  return `0 BEGIN PGM ${program.number} ${program.units}`;
}
export function endText(program: Program, n: number): string {
  return `${n} END PGM ${program.number} ${program.units}`;
}

export type EmitOptions = {
  /** Pad the program out to the full 99-line table with STOP lines and place
   *  END at line 100 — mirrors exactly what the DRO outputs. When false
   *  (default), END immediately follows the last content line (minimal form,
   *  the hypothesised correct shape for upload). */
  pad?: boolean;
};

/** All line strings of a program including BEGIN and END (and STOP padding when
 *  `pad`). This canonical list is shared by the text listing and the serial
 *  block builder. */
export function programLineStrings(program: Program, opts: EmitOptions = {}): string[] {
  const out: string[] = [beginText(program)];
  const content = program.lines;
  content.forEach((line, i) => out.push(lineText(line, i + 1, program.units)));

  if (opts.pad) {
    for (let n = content.length + 1; n <= MAX_LINES; n++) {
      out.push(`${n} STOP`);
    }
    out.push(endText(program, MAX_LINES + 1)); // line 100
  } else {
    out.push(endText(program, content.length + 1));
  }
  return out;
}

/** Human-readable Klartext listing of a program (Heidenhain `.H` style). */
export function programText(program: Program, opts: EmitOptions = {}): string {
  return programLineStrings(program, opts).join('\n') + '\n';
}
