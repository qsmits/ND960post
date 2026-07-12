// Minimal DXF text generator for tests (not a test suite itself).

export type TestCircle = { x: number; y: number; r: number; layer?: string };

export function circlesDxf(circles: TestCircle[], insunits?: number): string {
  const L: string[] = [];
  const pair = (code: number | string, val: number | string) => { L.push(String(code)); L.push(String(val)); };

  pair(0, 'SECTION'); pair(2, 'HEADER');
  if (insunits != null) { pair(9, '$INSUNITS'); pair(70, insunits); }
  pair(0, 'ENDSEC');

  pair(0, 'SECTION'); pair(2, 'ENTITIES');
  for (const c of circles) {
    pair(0, 'CIRCLE');
    pair(8, c.layer ?? '0');
    pair(10, c.x); pair(20, c.y); pair(30, 0);
    pair(40, c.r);
  }
  pair(0, 'ENDSEC');
  pair(0, 'EOF');
  return L.join('\n') + '\n';
}
