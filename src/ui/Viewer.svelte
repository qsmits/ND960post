<script lang="ts">
  import { onMount } from 'svelte';
  import type { Hole } from '../core/holes.js';
  import type { Entity, Point } from '../dxf/types.js';
  import type { Contour } from '../core/milling.js';
  import { bulgeArcPoints } from '../core/geometry.js';

  let {
    holes = [], onPickHole,
    entities = [], contours = [], selectedContourIds = [], onPickContour,
    edges = [], selectedLineIds = [], onPickEdge,
  }: {
    holes?: Hole[];
    onPickHole?: (id: string) => void;
    entities?: Entity[];
    contours?: Contour[];
    selectedContourIds?: string[];
    onPickContour?: (id: string) => void;
    edges?: { id: string; a: Point; b: Point }[];
    selectedLineIds?: string[];
    onPickEdge?: (id: string) => void;
  } = $props();

  let svgEl: SVGSVGElement;
  let viewW = $state(800);
  let viewH = $state(600);
  let scale = $state(4);
  let panX = $state(400);
  let panY = $state(300);
  let fitKey = $state('');

  const w2s = (x: number, y: number) => ({ x: panX + x * scale, y: panY - y * scale });

  const extent = $derived.by(() => {
    let minX = 0, minY = 0, maxX = 0, maxY = 0; // always include the datum origin
    const inc = (x: number, y: number) => {
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
    };
    for (const h of holes) {
      const r = Math.max(h.dia / 2, 0.5);
      inc(h.x - r, h.y - r); inc(h.x + r, h.y + r);
    }
    // Include the DXF backdrop / contours so fit-to-view frames the part even
    // in mill mode, where there are no holes.
    for (const e of entities) {
      if (e.type === 'LINE') { inc(e.start.x, e.start.y); inc(e.end.x, e.end.y); }
      else if (e.type === 'ARC' || e.type === 'CIRCLE') {
        inc(e.center.x - e.radius, e.center.y - e.radius);
        inc(e.center.x + e.radius, e.center.y + e.radius);
      } else { for (const v of e.vertices) inc(v.x, v.y); }
    }
    for (const c of contours) for (const v of c.verts) inc(v.x, v.y);
    return { minX, minY, maxX, maxY };
  });

  // Fit to view only when the extent or viewport changes (not on pan/zoom).
  $effect(() => {
    const e = extent;
    const key = `${e.minX.toFixed(2)},${e.minY.toFixed(2)},${e.maxX.toFixed(2)},${e.maxY.toFixed(2)}:${viewW}x${viewH}`;
    if (key === fitKey || viewW === 0 || viewH === 0) return;
    fitKey = key;
    const w = (e.maxX - e.minX) || 1;
    const h = (e.maxY - e.minY) || 1;
    const m = 0.85;
    scale = m * Math.min(viewW / w, viewH / h);
    panX = viewW / 2 - scale * (e.minX + e.maxX) / 2;
    panY = viewH / 2 + scale * (e.minY + e.maxY) / 2;
  });

  const palette = ['#4a9eff', '#48c774', '#f0a020', '#f05a5a', '#a06cff', '#20c0c0', '#c0c020', '#ff80c0'];
  const diaColor = $derived.by(() => {
    const dias = [...new Set(holes.map((h) => Math.round(h.dia * 1000) / 1000))].sort((a, b) => a - b);
    const m = new Map<number, string>();
    dias.forEach((d, i) => m.set(d, palette[i % palette.length]!));
    return m;
  });
  const colorOf = (h: Hole) => diaColor.get(Math.round(h.dia * 1000) / 1000) ?? '#888';

  const screenHoles = $derived(holes.map((h, i) => {
    const s = w2s(h.x, h.y);
    return { id: h.id, cx: s.x, cy: s.y, r: Math.max(4, (h.dia / 2) * scale), color: colorOf(h), n: i + 1 };
  }));
  const orderPath = $derived.by(() => {
    const o = w2s(0, 0);
    let d = `M ${o.x} ${o.y}`;
    for (const h of holes) { const s = w2s(h.x, h.y); d += ` L ${s.x} ${s.y}`; }
    return d;
  });
  const origin = $derived(w2s(0, 0));

  // Build an SVG path from vertices, honoring per-vertex bulge (arc to next vertex).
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

  // Backdrop: faint DXF geometry (non-CIRCLE — circles render as holes).
  const backdrop = $derived.by(() => {
    const segs: string[] = [];
    for (const e of entities) {
      if (e.type === 'LINE') {
        const a = w2s(e.start.x, e.start.y), b = w2s(e.end.x, e.end.y);
        segs.push(`M ${a.x} ${a.y} L ${b.x} ${b.y}`);
      } else if (e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') {
        if (!e.vertices.length) continue;
        segs.push(vertsPath(e.vertices, e.closed));
      } else if (e.type === 'ARC') {
        // sampled polyline (cosmetic; square parts have no arcs)
        const steps = 24;
        let sweep = e.endAngle - e.startAngle;
        while (sweep < 0) sweep += Math.PI * 2;
        let d = '';
        for (let i = 0; i <= steps; i++) {
          const ang = e.startAngle + (sweep * i) / steps;
          const s = w2s(e.center.x + e.radius * Math.cos(ang), e.center.y + e.radius * Math.sin(ang));
          d += (i === 0 ? 'M' : ' L') + ` ${s.x} ${s.y}`;
        }
        segs.push(d);
      }
    }
    return segs;
  });

  const contourPaths = $derived(contours.map((c) => ({ id: c.id, d: vertsPath(c.verts, true) })));

  // Zoom (wheel) — imperative, non-passive so preventDefault sticks.
  onMount(() => {
    const handler = (e: WheelEvent) => {
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * 0.001);
      const rect = svgEl.getBoundingClientRect();
      const sx = e.clientX - rect.left, sy = e.clientY - rect.top;
      panX = sx - (sx - panX) * factor;
      panY = sy - (sy - panY) * factor;
      scale *= factor;
    };
    svgEl.addEventListener('wheel', handler, { passive: false });
    return () => svgEl.removeEventListener('wheel', handler);
  });

  let dragging = false;
  let dragStart = { x: 0, y: 0, panX: 0, panY: 0 };
  function onDown(e: PointerEvent) {
    if (e.target !== svgEl) return; // don't pan when grabbing a hole
    dragging = true;
    dragStart = { x: e.clientX, y: e.clientY, panX, panY };
    svgEl.setPointerCapture(e.pointerId);
  }
  function onMove(e: PointerEvent) {
    if (!dragging) return;
    panX = dragStart.panX + (e.clientX - dragStart.x);
    panY = dragStart.panY + (e.clientY - dragStart.y);
  }
  function onUp() { dragging = false; }
</script>

<div class="canvas-wrap" bind:clientWidth={viewW} bind:clientHeight={viewH}>
  <svg bind:this={svgEl} width={viewW} height={viewH}
       onpointerdown={onDown} onpointermove={onMove} onpointerup={onUp} onpointerleave={onUp}>
    {#each backdrop as d}
      <path {d} fill="none" stroke="#3a3d44" stroke-width="1" />
    {/each}
    {#each contourPaths as c (c.id)}
      <path d={c.d} fill="none"
            stroke={selectedContourIds.includes(c.id) ? '#f0a020' : '#6a6f7a'}
            stroke-width={selectedContourIds.includes(c.id) ? 2.5 : 1.5}
            style={onPickContour ? 'cursor:pointer' : ''}
            role={onPickContour ? 'button' : undefined}
            tabindex={onPickContour ? -1 : undefined}
            onclick={() => onPickContour?.(c.id)} />
    {/each}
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
    <path d={orderPath} fill="none" stroke="#555" stroke-width="1" stroke-dasharray="4 3" />
    {#each screenHoles as h (h.id)}
      <circle cx={h.cx} cy={h.cy} r={h.r} fill="none" stroke={h.color} stroke-width="1.5"
              role="button" tabindex="-1" style="cursor:pointer"
              onclick={() => onPickHole?.(h.id)} />
      <circle cx={h.cx} cy={h.cy} r="1.5" fill={h.color} />
      <text x={h.cx} y={h.cy - h.r - 3} fill="#9aa0aa" font-size="10" text-anchor="middle">{h.n}</text>
    {/each}
    <line x1={origin.x - 9} y1={origin.y} x2={origin.x + 9} y2={origin.y} stroke="#4a9eff" stroke-width="1.2" />
    <line x1={origin.x} y1={origin.y - 9} x2={origin.x} y2={origin.y + 9} stroke="#4a9eff" stroke-width="1.2" />
  </svg>
  <div style="position:absolute;left:8px;bottom:8px;color:#9aa0aa;font-size:11px;pointer-events:none">
    {holes.length} holes · drag to pan · scroll to zoom · click a hole to set datum
  </div>
</div>
