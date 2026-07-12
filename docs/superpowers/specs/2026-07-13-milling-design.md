# Milling feature — design (2026-07-13)

## Goal

Add a **milling mode** to nd960post that turns a rectilinear DXF contour into an
ND960 program of single-axis positioning moves with radius compensation
(R+/R−/R0), editable in a table before export/upload. Approach **C (hybrid)**:
pick a contour to pre-fill the rows, then hand-edit; you can also build a program
by hand with no DXF.

The DRO is going on a secondary manual machine beside the user's CNCs; this is an
occasional-use "good to have" for pre/post-processing square features (pockets,
slots, steps, squaring stock). Scope is deliberately lean.

## The ND960 milling model (from the manual)

The programmable table is a flat list of **single-axis** moves; there is no arc
or simultaneous-axis interpolation (confirmed: the only "circle" features are the
bolt-hole-circle and hole-row *drilling* cycles). You mill by "moving to zero":
each line positions one axis to a nominal target, and **R+/R− is a per-move ±
tool-radius offset on the moved axis** — the DRO adds (R+) or subtracts (R−) the
tool radius (set on the machine, not in the program) so the tool *face* lands on
the dimension. R0 = no offset (tool centre on the line).

Manual's worked example (the program is structurally identical to our drilling
table — same 99-line store, same line format):

```
1   Y +20   R+
2   X +30   R-
3  IY +30   R0
4   X +60   R+
```

Our `emit.ts::lineText` already renders `{kind:'pos', axis, value, incremental,
comp}` as `n <flag><axis><±value> <comp>`, e.g. `1  X+10.000 R+`. So milling needs
**no new line type** — it produces `PositioningLine[]` and wraps them in the
existing `Program`.

## The contour → rows rule

On a closed rectilinear contour, each axis-parallel edge is a **face** at a
coordinate on the axis *perpendicular* to the edge. Pre-fill emits **one row per
edge**:

- **axis** = perpendicular to the edge (horizontal edge → a Y face; vertical edge
  → an X face).
- **value** = that face's coordinate (datum-relative, absolute).
- **comp** = from the edge's **outward normal** and the inside/outside choice.

Comp sign is fully determined by *true geometry* + side:

1. Compute the contour's signed area to know its real orientation; derive each
   edge's outward normal (perpendicular, pointing away from the enclosed area).
2. Tool-centre offset direction along the face axis:
   - `inside` (pocket): opposite the outward normal.
   - `outside` (boss): along the outward normal.
   - `on-line`: none → **R0**.
3. If the offset points in the **+** direction of the face axis → **R+**; in the
   **−** direction → **R−**.

Worked check — rectangular **pocket, inside** (min faces get R+, max faces R−):

```
X <xmin> R+     X <xmax> R-     Y <ymin> R+     Y <ymax> R-
```

`outside` flips every sign. `on-line` makes them all R0.

**Direction toggle changes only row ORDER** (which face you start from / which way
you travel — climb vs conventional), *not* the comp tags, because the normals come
from true geometry, not from the chosen traversal direction. This is the important
correctness point: comp depends on inside/outside only.

**Sign caveat.** The +/− convention above is my reading of the manual. It is
isolated in a single `compFor()` function and pinned by a test, so if a
verification cut on the DRO shows it reversed, it is a one-line, one-test change.
Flag this in the UI ("verify R+/- with a test cut").

## Architecture

### Core — new `src/core/milling.ts`

- `type Contour = { id: string; verts: Point[]; closed: boolean }` — vertices in
  order; closed contours repeat/close implicitly.
- `detectContours(doc: DxfDocument, opts?: { layers?: string[] }): { contours: Contour[]; warnings: string[] }`
  - Sources: closed `LWPOLYLINE`/`POLYLINE` (vertices + closed flag), and closed
    loops assembled from `LINE` entities by endpoint matching within a small
    tolerance. Copy the minimal segment-join logic from agie-processor
    (`src/chain/components.ts` is the reference) — we need only a fraction of it
    since we are rectilinear-only. **Do not import agie-processor; copy.**
  - Keep only axis-parallel edges (`|dx|<tol` or `|dy|<tol`). A contour containing
    any non-axis-parallel (arc/diagonal) edge is still returned but flagged; its
    skipped edges are reported in `warnings`.
- `contourToLines(contour, opts: { side: 'inside'|'outside'|'on-line'; startIndex?: number; direction?: 'cw'|'ccw' }): { lines: PositioningLine[]; warnings: string[] }`
  - Walk edges from `startIndex` in `direction` order; per axis-parallel edge emit
    one absolute `PositioningLine` per the rule above; skip + warn on non-axis
    edges. `compFor(faceAxisSign, side)` is the single sign authority.
- `buildMillingProgram(lines, opts: { startNumber?: number; units?: Units }): Program[]`
  - Thin wrapper: chunk into ≤`MAX_LINES` programs (reuse the same split
    discipline as `buildPrograms`), never splitting mid-contour where avoidable.
    Reuses `Program`, `emit.ts`, and the serial path unchanged.

Datum is applied upstream (same `applyDatum` the drilling path uses) so milling
coordinates are datum-relative, consistent with the DRO zero.

### State — `src/ui/state.svelte.ts`

- `mode = $state<'drill' | 'mill'>('drill')`.
- Mill fields: `millLines = $state<PositioningLine[]>([])` (the editable table —
  the single source of truth for the emitted program), `millSide`,
  `millDirection`, `selectedContourId`, `startIndex`.
- Derived: `contours` (from `detectContours`), and a mill `plan`/`programs`/
  `programsText`/sheet that derive from `millLines` exactly as drilling derives
  from holes. `pickContour(id)` runs `contourToLines` and *replaces* `millLines`
  (a confirm/replace guard if the user has hand-edits — keep simple: replace, it's
  the pre-fill action).

### UI — `src/ui/App.svelte`

- A **Drill / Mill** toggle at the top of the sidebar.
- Mill sidebar: `side` (inside/outside/on-line), `direction` toggle, a
  "click a contour to pre-fill" hint, and an **editable rows table**: per row
  `axis` (X/Y/Z) · `value` · abs/inc checkbox · `comp` (R0/R+/R−), with
  add / delete / move ↑↓. Pre-fill emits absolute rows; the user may mark any row
  incremental (value used as entered — no auto-delta in v1). A one-line warning
  banner shows `contourToLines`/`detectContours` warnings and the R+/- verify note.
- Export (.h / sheet) and the DRO serial section are reused as-is; they operate on
  whatever program the active mode produces.

### Viewer — `src/ui/Viewer.svelte`

- Draw the DXF geometry (`LINE`/`ARC`/`LWPOLYLINE`/`POLYLINE`) faintly as a
  backdrop (new optional `entities` prop). In mill mode, highlight the selected
  contour and make edges clickable to select + pre-fill (`onPickContour(id)`).
- Drill mode behaviour (holes, order path, datum crosshair, click-to-set-datum)
  is unchanged. The backdrop is the same capability we would later want for the
  EDM start-hole workflow.

## Reused unchanged

`emit.ts`, `serial/transfer.ts`, `serial/webserial.ts`, `core/datum.ts`,
`core/program.ts` (`Program`/`PositioningLine`/`MAX_LINES`), program-number &
incremental handling, upload (EXT) / read (FE).

## Out of scope for v1 (flagged, never silently dropped)

- Arcs and diagonals (reported as skipped edges).
- Z / plunge depth and depth-of-cut passes.
- Combining multiple contours into one program (pick one contour at a time; hand-
  append rows if needed).
- Lead-ins / tabs / entry moves.
- A minimal milling sheet lists the ordered faces (step, axis, value, comp); the
  hole-oriented drilling sheet is not reused for milling.

## Testing

- `contourToLines`: rectangle **pocket (inside)** → 4 rows with expected axes,
  values, and comps; **boss (outside)** → signs flipped; an L-shape/staircase →
  matches the manual example ordering; a contour with a diagonal edge → that edge
  skipped + a warning.
- `detectContours`: a closed LWPOLYLINE and a loop assembled from separate LINEs
  both yield one contour; an open chain is not closed.
- Direction toggle reorders rows but leaves comps unchanged (pins the correctness
  point).
- Emit round-trip: a milling `Program` → `programText` matches expected Klartext
  (`n  X+..R+` etc.).
- `compFor` convention pinned by an explicit test so a hardware-driven flip is a
  deliberate one-line change.
- All existing tests and `tsc`/`build:web` stay green.

## Verification items

- One test cut / dry-run on the DRO to confirm the R+/R− sign convention.
