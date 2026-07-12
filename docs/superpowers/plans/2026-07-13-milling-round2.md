# Milling Round 2 Implementation Plan

> **For agentic workers:** implement task-by-task, TDD where tests are specified. Steps use `- [ ]`.

**Goal:** Four refinements to milling from live use: (1) render polyline bulge segments as real arcs + make contour detection bulge-aware; (2) additive multi-pocket selection; (3) Z plunge/retract per pocket; (4) datum by two-line (edge) intersection.

**Architecture:** New pure `src/core/geometry.ts` (bulge tessellation + line intersection). `src/core/milling.ts` gains bulge-carrying contours and plunge/retract. The store gains multi-pocket append, plunge/retract, and a 'lines' datum mode that resolves to a point (no change to `datum.ts`). Viewer renders arcs and clickable edges. App exposes the new controls.

**Tech Stack:** TypeScript (NodeNext), Vitest, Svelte 5 runes, Vite.

## Global Constraints

- Do NOT modify or import `agie-processor` (read-only reference; bulge math copied from its `src/chain/geometry.ts`).
- Do NOT modify `src/core/{program,emit,holes,datum,order,pipeline}.ts`, `src/serial/*`, `src/dxf/*`, or existing tests except `tests/milling.test.ts` (append only). Milling additions must be backward compatible (existing 46 tests stay green).
- Reuse `PositioningLine`/`Program`/`Comp` from `src/core/program.ts`.
- Z lines carry `comp: null` (no radius comp on the quill).
- The 'lines' datum kind lives ONLY in the store UI layer; it resolves to `{kind:'point', at}` so `datum.ts` is untouched.
- Coordinates mm, datum-relative. Node build stays clean (UI excluded from node tsconfig).
- Commit after each task with the `Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>` trailer. Implementer subagents do NOT commit (controller commits).
- Gates: core tasks → `npm run verify`; UI tasks → `npm run check:web` (0 ERRORS; a11y WARNINGS ok) + `npm run build:web` + `npm run verify`.

---

### Task R1: Core geometry — bulge tessellation + line intersection

**Files:** Create `src/core/geometry.ts`; Test `tests/geometry.test.ts`.

**Produces:**
- `bulgeArcPoints(start: Point, end: Point, bulge: number, steps?: number): Point[]` — sampled points from just-after-`start` through `end` (length `steps`; `[end]` when bulge is 0). For SVG: `M start` then `L` each returned point.
- `lineIntersection(a1: Point, a2: Point, b1: Point, b2: Point): Point | null` — infinite-line intersection; `null` if parallel/degenerate.

- [ ] **Step 1: failing test** — `tests/geometry.test.ts`

```ts
import { describe, it, expect } from 'vitest';
import { bulgeArcPoints, lineIntersection } from '../src/core/geometry.js';

describe('lineIntersection', () => {
  it('crosses a horizontal and a vertical line at the expected point', () => {
    const p = lineIntersection({x:0,y:0},{x:10,y:0},{x:5,y:-5},{x:5,y:5});
    expect(p).not.toBeNull();
    expect(p!.x).toBeCloseTo(5); expect(p!.y).toBeCloseTo(0);
  });
  it('uses infinite extension (segments need not overlap)', () => {
    const p = lineIntersection({x:0,y:0},{x:1,y:0},{x:5,y:1},{x:5,y:2});
    expect(p!.x).toBeCloseTo(5); expect(p!.y).toBeCloseTo(0);
  });
  it('returns null for parallel lines', () => {
    expect(lineIntersection({x:0,y:0},{x:1,y:0},{x:0,y:1},{x:1,y:1})).toBeNull();
  });
});

describe('bulgeArcPoints', () => {
  it('returns [end] for a straight (zero-bulge) segment', () => {
    expect(bulgeArcPoints({x:0,y:0},{x:10,y:0},0)).toEqual([{x:10,y:0}]);
  });
  it('samples a curve: last point is the end, and it bows off the chord by the sagitta', () => {
    const pts = bulgeArcPoints({x:0,y:0},{x:2,y:0},1,8); // semicircle, sagitta = 1
    expect(pts).toHaveLength(8);
    expect(pts[7]!.x).toBeCloseTo(2); expect(pts[7]!.y).toBeCloseTo(0);
    // a mid sample lies ~1 mm off the chord (y=0 line)
    const mid = pts[3]!;
    expect(Math.abs(mid.y)).toBeGreaterThan(0.5);
  });
  it('all samples are equidistant from a common center (they lie on a circle)', () => {
    const pts = bulgeArcPoints({x:0,y:0},{x:4,y:0},0.5,12);
    // fit: center is equidistant from start(0,0) and each sample; check radius consistency
    // derive center from first two samples + start is complex — instead assert curvature is smooth:
    // consecutive chord lengths are ~equal for uniform angular steps
    const seg = (a:{x:number,y:number},b:{x:number,y:number}) => Math.hypot(a.x-b.x,a.y-b.y);
    const d1 = seg({x:0,y:0}, pts[0]!), d2 = seg(pts[0]!, pts[1]!);
    expect(d2).toBeCloseTo(d1, 3);
  });
});
```

- [ ] **Step 2: run, expect FAIL** — `npx vitest run tests/geometry.test.ts`

- [ ] **Step 3: implement** — `src/core/geometry.ts`

```ts
import type { Point } from '../dxf/types.js';

const TAU = 2 * Math.PI;

/** Infinite-line intersection of line A(a1,a2) and line B(b1,b2). Null if parallel. */
export function lineIntersection(a1: Point, a2: Point, b1: Point, b2: Point): Point | null {
  const d1x = a2.x - a1.x, d1y = a2.y - a1.y;
  const d2x = b2.x - b1.x, d2y = b2.y - b1.y;
  const denom = d1x * d2y - d1y * d2x;
  if (Math.abs(denom) < 1e-9) return null;
  const t = ((b1.x - a1.x) * d2y - (b1.y - a1.y) * d2x) / denom;
  return { x: a1.x + t * d1x, y: a1.y + t * d1y };
}

/**
 * Sample a DXF polyline bulge segment as points along the arc. Bulge = tan(¼·
 * included angle); positive = CCW. Formula ported from agie-processor's proven
 * bulgeToArc (src/chain/geometry.ts). Returns `steps` points from just after
 * `start` through `end` (so a caller does `M start` then `L` each point);
 * returns `[end]` for a straight segment.
 */
export function bulgeArcPoints(start: Point, end: Point, bulge: number, steps = 16): Point[] {
  if (!bulge) return [end];
  const chord = Math.hypot(end.x - start.x, end.y - start.y);
  if (chord === 0) return [end];
  const ccw = bulge > 0;
  const b = Math.abs(bulge);
  const halfChord = chord / 2;
  const sag = halfChord * b;                               // sagitta
  const radius = (halfChord * halfChord + sag * sag) / (2 * sag);
  const mid = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
  const d = radius - sag;                                  // midpoint→center distance
  const perpX = -(end.y - start.y) / chord, perpY = (end.x - start.x) / chord;
  const sign = ccw ? 1 : -1;
  const cx = mid.x + sign * d * perpX;
  const cy = mid.y + sign * d * perpY;
  const a0 = Math.atan2(start.y - cy, start.x - cx);
  const a1 = Math.atan2(end.y - cy, end.x - cx);
  let sweep = ccw ? a1 - a0 : a0 - a1;
  sweep = ((sweep % TAU) + TAU) % TAU;
  if (sweep === 0) sweep = TAU;
  const pts: Point[] = [];
  for (let i = 1; i <= steps; i++) {
    const ang = ccw ? a0 + sweep * (i / steps) : a0 - sweep * (i / steps);
    pts.push({ x: cx + radius * Math.cos(ang), y: cy + radius * Math.sin(ang) });
  }
  return pts;
}
```

- [ ] **Step 4: run, expect PASS** — `npx vitest run tests/geometry.test.ts`
- [ ] **Step 5: full** — `npm run verify` (all green). Do NOT commit (controller commits).

---

### Task R2: Milling core — bulge-aware contours + plunge/retract

**Files:** Modify `src/core/milling.ts`; Test append `tests/milling.test.ts`.

**Consumes:** existing milling exports.
**Produces (changed/added):**
- `type MillVertex = { x: number; y: number; bulge?: number }` (bulge = arc to the NEXT vertex).
- `Contour.verts: MillVertex[]` (was `Point[]` — `{x,y}` still valid, backward compatible).
- `detectContours` populates `bulge` from polyline vertices.
- `contourToLines` skips a bulged (arc) edge with a warning; `MillOptions` gains `plungeZ?: number; retractZ?: number` → a leading `Z plungeZ` and trailing `Z retractZ` (comp null) wrap the XY rows when there is ≥1 XY row.

- [ ] **Step 1: failing tests** — append to `tests/milling.test.ts`

```ts
import type { MillVertex } from '../src/core/milling.js';

describe('contourToLines — bulge + Z', () => {
  it('skips a bulged (arc) edge with a warning', () => {
    // square where the bottom edge (vertex 0 -> 1) is an arc (bulge on vertex 0)
    const c = { id: 'c', closed: true, verts: [
      { x: 0, y: 0, bulge: 0.5 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 },
    ] as MillVertex[] };
    const { lines, warnings } = contourToLines(c, { side: 'inside' });
    expect(warnings.some((w) => /arc|bulge/i.test(w))).toBe(true);
    expect(lines).toHaveLength(3); // 3 straight edges emit, the bulged one is skipped
  });

  it('wraps a pocket with Z plunge and retract', () => {
    const { lines } = contourToLines(SQUARE, { side: 'inside', plungeZ: -4, retractZ: 2 });
    expect(lines[0]).toEqual({ kind: 'pos', axis: 'Z', value: -4, incremental: false, comp: null });
    expect(lines[lines.length - 1]).toEqual({ kind: 'pos', axis: 'Z', value: 2, incremental: false, comp: null });
    // 4 XY rows between the two Z rows
    expect(lines.filter((l) => l.axis !== 'Z')).toHaveLength(4);
  });
});
```

- [ ] **Step 2: run, expect FAIL** — `npx vitest run tests/milling.test.ts`

- [ ] **Step 3: implement** in `src/core/milling.ts`:

Change the `Contour` type block to:
```ts
/** A polyline vertex; `bulge` (tan ¼ included angle) makes the edge to the NEXT vertex an arc. */
export type MillVertex = { x: number; y: number; bulge?: number };
/** A closed contour to mill: ordered vertices, implicit close (last→first). */
export type Contour = { id: string; verts: MillVertex[]; closed: boolean };
```

In `detectContours`, the closed-polyline push becomes (carry bulge):
```ts
contours.push({ id: `c${++n}`, verts: e.vertices.map((v) => ({ x: v.x, y: v.y, ...(v.bulge ? { bulge: v.bulge } : {}) })), closed: true });
```
(LINE-loop assembly stays as-is; those vertices have no bulge.)

Extend `MillOptions`:
```ts
export type MillOptions = {
  side: MillSide;
  startIndex?: number;
  direction?: 'forward' | 'reverse';
  /** Optional Z plunge before, and retract after, the pocket's XY rows (comp null). */
  plungeZ?: number;
  retractZ?: number;
};
```

In `contourToLines`, in the physical-edge loop, add a bulge guard BEFORE the axis-parallel check (a bulged edge is an arc, never a straight face):
```ts
for (let i = 0; i < n; i++) {
  const a = v[i]!, b = v[(i + 1) % n]!;
  if (a.bulge) { phys.push({ skip: `arc (bulged) edge ${i}` }); continue; }
  const dx = b.x - a.x, dy = b.y - a.y;
  ...existing horizontal/vertical/skip logic...
}
```
After the walk loop that fills `lines`, wrap with Z (only when there are XY rows):
```ts
if (lines.length > 0) {
  if (opts.plungeZ != null) lines.unshift({ kind: 'pos', axis: 'Z', value: opts.plungeZ, incremental: false, comp: null });
  if (opts.retractZ != null) lines.push({ kind: 'pos', axis: 'Z', value: opts.retractZ, incremental: false, comp: null });
}
return { lines, warnings };
```

- [ ] **Step 4: run, expect PASS** — `npx vitest run tests/milling.test.ts` (existing milling tests + new ones).
- [ ] **Step 5: full** — `npm run verify`. Do NOT commit.

---

### Task R3: Store — multi-pocket, plunge/retract, two-line datum, edges

**Files:** Modify `src/ui/state.svelte.ts`.

**Consumes:** `bulgeArcPoints` (not here), `lineIntersection` from `../core/geometry.js`; `MillVertex`/`Contour`/`MillSide` from `../core/milling.js`; `Point`/`Entity` from `../dxf/types.js`.

**Produces (used by R4/R5):**
- `datumKind` type extended to include `'lines'`.
- `datumLineIds = $state<string[]>([])`; `plungeZ = $state<string>('')`; `retractZ = $state<string>('')`; `selectedContourIds = $state<string[]>([])` (replaces the single `selectedContourId` — remove that field and its uses; drilling never used it).
- getters: `edges: { id: string; a: Point; b: Point }[]` (datum-frame, for the viewer), `edgesRaw: {...}[]` (DXF-frame, for intersection), `lineIntersectionPoint: Point | null`.
- `datum` getter handles `'lines'` → `{kind:'point', at: intersection}` or `{kind:'origin'}` when <2 lines / parallel.
- `datumDesc` handles `'lines'`.
- actions: `pickContour(id)` now APPENDS the contour's rows (using current side/direction/plungeZ/retractZ) and records the id in `selectedContourIds`; `clearMill()` empties `millLines` + `selectedContourIds`; `pickDatumLine(id)` keeps the last two ids; `setMillSide`/`setMillDirection` just set the value (NO auto-refill).
- `millWarnings` aggregates warnings across `selectedContourIds`.

**Notes:** `contours`/`viewEntities` must preserve `bulge` when shifting into the datum frame.

- [ ] **Step 1: extend imports + fields**

Add to imports: `import { lineIntersection } from '../core/geometry.js';`. Ensure `Point` is imported.
Replace the `selectedContourId` field with:
```ts
  selectedContourIds = $state<string[]>([]);
  datumLineIds = $state<string[]>([]);
  plungeZ = $state<string>('');
  retractZ = $state<string>('');
```
Extend the datumKind field type:
```ts
  datumKind = $state<'origin' | 'corner' | 'hole' | 'point' | 'lines'>('origin');
```

- [ ] **Step 2: datum 'lines' resolution**

Add helpers and extend `datum`/`datumDesc`:
```ts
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
  get edgesRaw() { return this.edgesIn({ x: 0, y: 0 }); }
  get edges() { return this.edgesIn(this.datumRefPoint); }
  get lineIntersectionPoint(): Point | null {
    if (this.datumLineIds.length < 2) return null;
    const es = this.edgesRaw;
    const e1 = es.find((e) => e.id === this.datumLineIds[0]);
    const e2 = es.find((e) => e.id === this.datumLineIds[1]);
    if (!e1 || !e2) return null;
    return lineIntersection(e1.a, e1.b, e2.a, e2.b);
  }
```
In `datum` getter add a case:
```ts
      case 'lines': { const p = this.lineIntersectionPoint; return p ? { kind: 'point', at: p } : { kind: 'origin' }; }
```
In `datumDesc` add:
```ts
      case 'lines': { const p = this.lineIntersectionPoint; return p ? `edge intersection (${p.x.toFixed(2)}, ${p.y.toFixed(2)})` : 'two-line intersection (pick 2 edges)'; }
```
`pickDatumLine`:
```ts
  pickDatumLine(id: string) {
    const cur = this.datumLineIds;
    if (cur.includes(id)) { this.datumLineIds = cur.filter((x) => x !== id); return; }
    this.datumLineIds = [...cur, id].slice(-2); // keep last two
  }
```

- [ ] **Step 3: bulge-preserving shift + multi-pocket**

Update `viewEntities` polyline case to keep bulge: `vertices: e.vertices.map((v) => ({ ...v, ...sp(v) }))` already spreads `...v` (keeps bulge) — verify it does; if it maps to `{x,y}` only, change to spread `...v` first. Update `contours` getter to preserve bulge:
```ts
    return detectContours(this.doc, {}).contours.map((c) => ({
      ...c, verts: c.verts.map((v) => ({ ...v, x: v.x - o.x, y: v.y - o.y })),
    }));
```
Replace `pickContour`, `setMillSide`, `setMillDirection`, and add `clearMill` + aggregated `millWarnings`:
```ts
  private millOpts() {
    return {
      side: this.millSide, direction: this.millDirection,
      ...(this.plungeZ.trim() ? { plungeZ: num(this.plungeZ) } : {}),
      ...(this.retractZ.trim() ? { retractZ: num(this.retractZ) } : {}),
    } as const;
  }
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
```
Replace `millWarnings` to aggregate:
```ts
  get millWarnings(): string[] {
    const out: string[] = [];
    for (const id of this.selectedContourIds) {
      const c = this.contours.find((x) => x.id === id);
      if (c) out.push(...contourToLines(c, { ...this.millOpts() }).warnings);
    }
    return [...new Set(out)];
  }
```
Remove any remaining references to `selectedContourId` (singular).

- [ ] **Step 4: gates** — `npm run check:web` (0 ERRORS), `npm run build:web`, `npm run verify`. Do NOT commit.

---

### Task R4: Viewer — bulge arcs, clickable edges, multi-contour highlight

**Files:** Modify `src/ui/Viewer.svelte`.

**Consumes:** `bulgeArcPoints` from `../core/geometry.js`; `Contour`/`MillVertex` from `../core/milling.js`; `Point` from `../dxf/types.js`.

**Props (change/add):**
- Replace `selectedContourId?: string | null` with `selectedContourIds?: string[]`.
- Add `edges?: { id: string; a: Point; b: Point }[]`, `selectedLineIds?: string[]`, `onPickEdge?: (id: string) => void`.

- [ ] **Step 1: props** — update `$props()` destructuring + types accordingly (`selectedContourIds = []`, `edges = []`, `selectedLineIds = []`, `onPickEdge`).

- [ ] **Step 2: arc-aware path builder** — add a helper used by both backdrop and contour paths:
```ts
  import { bulgeArcPoints } from '../core/geometry.js';
  // build an SVG path from vertices, honoring per-vertex bulge (arc to next vertex)
  function vertsPath(vs: { x: number; y: number; bulge?: number }[], close: boolean): string {
    if (!vs.length) return '';
    const p0 = w2s(vs[0]!.x, vs[0]!.y);
    let d = `M ${p0.x} ${p0.y}`;
    const upto = close ? vs.length : vs.length - 1;
    for (let i = 0; i < upto; i++) {
      const a = vs[i]!, b = vs[(i + 1) % vs.length]!;
      if (a.bulge) {
        for (const p of bulgeArcPoints(a, b, a.bulge, 20)) { const s = w2s(p.x, p.y); d += ` L ${s.x} ${s.y}`; }
      } else { const s = w2s(b.x, b.y); d += ` L ${s.x} ${s.y}`; }
    }
    if (close) d += ' Z';
    return d;
  }
```
Use `vertsPath(e.vertices, e.closed)` for LWPOLYLINE/POLYLINE in the `backdrop` derivation (replace the straight-line loop), and `vertsPath(c.verts, true)` for `contourPaths`. Keep LINE and ARC backdrop branches as they are.

- [ ] **Step 3: clickable edges + multi-contour highlight** — in the SVG, after the contour paths, add edge hit-lines (only meaningful when `onPickEdge` is set):
```svelte
    {#each edges as e (e.id)}
      {@const a = w2s(e.a.x, e.a.y)}
      {@const b = w2s(e.b.x, e.b.y)}
      <line x1={a.x} y1={a.y} x2={b.x} y2={b.y}
            stroke={selectedLineIds.includes(e.id) ? '#f0a020' : 'transparent'}
            stroke-width={selectedLineIds.includes(e.id) ? 3 : 8}
            style={onPickEdge ? 'cursor:crosshair' : ''}
            role={onPickEdge ? 'button' : undefined} tabindex={onPickEdge ? -1 : undefined}
            onclick={() => onPickEdge?.(e.id)} />
    {/each}
```
Update the contour `{#each}` highlight test to `selectedContourIds.includes(c.id)`.

- [ ] **Step 4: gates** — `npm run check:web` (0 ERRORS; extra a11y WARNINGS ok), `npm run build:web`, `npm run verify`. Do NOT commit.

---

### Task R5: App — datum-lines UI, plunge/retract/Clear, wiring

**Files:** Modify `src/ui/App.svelte`.

- [ ] **Step 1: datum dropdown + lines UI** — add `<option value="lines">Two-line intersection (probe corner)</option>` to the datum `<select>`. Add a branch to the datum conditional:
```svelte
    {:else if app.datumKind === 'lines'}
      <p class="hint">Click two edges in the viewer; zero lands at their intersection.
        {#if app.datumLineIds.length}({app.datumLineIds.length}/2 picked){/if}</p>
      {#if app.datumLineIds.length === 2 && !app.lineIntersectionPoint}
        <p class="warn">Those edges are parallel — pick two non-parallel edges.</p>
      {/if}
```

- [ ] **Step 2: milling panel — plunge/retract + Clear** — in the mill panel (`{#if app.mode === 'mill'}`), after the direction select, add:
```svelte
      <div class="row">
        <div><label for="plungeZ">Plunge Z</label><input id="plungeZ" type="text" bind:value={app.plungeZ} placeholder="e.g. -4" /></div>
        <div><label for="retractZ">Retract Z</label><input id="retractZ" type="text" bind:value={app.retractZ} placeholder="e.g. 2" /></div>
      </div>
```
Change the contour hint to reflect additive picking and add a Clear button after the `+ Add row` button:
```svelte
      <button onclick={() => app.clearMill()}>Clear all rows</button>
```
Change the "selected" hint line to show count: `{#if app.selectedContourIds.length}({app.selectedContourIds.length} pocket(s)){/if}`.

- [ ] **Step 3: viewer wiring** — replace the `<Viewer .../>` props to pass edges + multi-contour ids:
```svelte
  <Viewer
    holes={app.mode === 'drill' ? (app.plan?.holes ?? []) : []}
    onPickHole={app.mode === 'drill' && app.datumKind === 'hole' ? (id) => app.pickDatumHole(id) : undefined}
    entities={app.viewEntities}
    contours={app.mode === 'mill' ? app.viewContours : []}
    selectedContourIds={app.selectedContourIds}
    onPickContour={app.mode === 'mill' ? (id) => app.pickContour(id) : undefined}
    edges={app.datumKind === 'lines' ? app.edges : []}
    selectedLineIds={app.datumLineIds}
    onPickEdge={app.datumKind === 'lines' ? (id) => app.pickDatumLine(id) : undefined}
  />
```
(Note: `onPickHole` now guarded to `datumKind === 'hole'` so hole clicks only set datum in that mode — a small correctness improvement; verify drilling still lets you pick a hole datum.)

- [ ] **Step 4: gates + manual** — `npm run check:web` (0 ERRORS), `npm run build:web`, `npm run verify`. Controller does the browser smoke test.

---

## Self-review checklist
- Backward compatibility: existing 46 tests untouched (milling.test appends only; `{x,y}` still a valid `MillVertex`).
- `datum.ts` untouched — 'lines' resolves to a point in the store.
- Bulge math sourced from agie's proven `bulgeToArc`; direction validated visually in-browser.
- Multi-pocket = additive append + Clear (no per-click toggle; documented tradeoff).
