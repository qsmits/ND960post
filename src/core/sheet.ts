import type { Hole } from './holes.js';
import { diameters } from './holes.js';
import type { Units } from './program.js';

export type SheetMeta = {
  title?: string;
  datum?: string;   // human description of where zero is
  units?: Units;
};

function fmt(v: number, units: Units): string {
  return v.toFixed(units === 'INCH' ? 4 : 3);
}

/**
 * Printable drilling sheet (Markdown): a summary of drills by diameter, then
 * the holes in drilling order with running sequence and X/Y from the datum.
 * Doubles as a hand-drilling guide and a cross-check against the DRO program.
 */
export function drillingSheet(holes: Hole[], meta: SheetMeta = {}): string {
  const units: Units = meta.units ?? 'MM';
  const u = units === 'INCH' ? 'in' : 'mm';
  const lines: string[] = [];

  lines.push(`# ${meta.title ?? 'ND960 drilling sheet'}`);
  lines.push('');
  if (meta.datum) lines.push(`**Datum (display zero):** ${meta.datum}`);
  lines.push(`**Holes:** ${holes.length}`);
  lines.push('');

  // Drill summary by diameter.
  const dias = diameters(holes);
  const counts = new Map<number, number>();
  for (const d of dias) counts.set(d, 0);
  const f = 1000;
  for (const h of holes) {
    const k = Math.round(h.dia * f) / f;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  lines.push('## Drills');
  lines.push('');
  lines.push(`| Ø (${u}) | Count |`);
  lines.push('|---:|---:|');
  for (const d of dias) {
    lines.push(`| ${d > 0 ? fmt(d, units) : '—'} | ${counts.get(d) ?? 0} |`);
  }
  lines.push('');

  // Holes in drilling order.
  lines.push('## Holes (in order)');
  lines.push('');
  lines.push(`| # | Ø (${u}) | X (${u}) | Y (${u}) |`);
  lines.push('|---:|---:|---:|---:|');
  holes.forEach((h, i) => {
    lines.push(`| ${i + 1} | ${h.dia > 0 ? fmt(h.dia, units) : '—'} | ${fmt(h.x, units)} | ${fmt(h.y, units)} |`);
  });
  lines.push('');
  return lines.join('\n');
}
