<script lang="ts">
  import { app } from './state.svelte.js';
  import Viewer from './Viewer.svelte';
  import { webSerialSupported, connectWebSerial, type WebSerialConn } from '../serial/webserial.js';
  import { sendProgram, receiveProgram } from '../serial/transfer.js';

  const supported = webSerialSupported();

  // --- file loading -----------------------------------------------------
  function onFileChange(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    file.text().then((text) => app.loadDxf(file.name, text));
    input.value = '';
  }

  // --- export -------------------------------------------------------------
  const baseName = $derived((app.filename ?? 'program').replace(/\.[^./\\]+$/, ''));

  function download(filename: string, text: string) {
    const blob = new Blob([text], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  // --- summary --------------------------------------------------------------
  const diaCounts = $derived.by(() => {
    const p = app.plan;
    if (!p) return [] as { dia: number; count: number }[];
    return app.diameters.map((d) => ({
      dia: d,
      count: p.holes.filter((h) => Math.round(h.dia * 1000) / 1000 === d).length,
    }));
  });

  // --- serial (DRO) ---------------------------------------------------------
  let conn = $state<WebSerialConn | null>(null);
  let serialLog = $state('');
  let busy = $state(false);

  function logLine(s: string) {
    serialLog += (serialLog ? '\n' : '') + s;
  }

  async function connect() {
    try {
      conn = await connectWebSerial();
      logLine('connected');
    } catch (e) {
      logLine(`connect error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async function disconnect() {
    if (!conn) return;
    try {
      await conn.close();
    } finally {
      conn = null;
      logLine('disconnected');
    }
  }

  async function upload() {
    if (!conn) return;
    const prog = app.activePrograms[0];
    if (!prog) return;
    busy = true;
    logLine(`On the DRO: set import to EXT and arm read-in for program NUMBER ${prog.number} (must match), then this waits for XON.`);
    try {
      const r = await sendProgram(conn.io, prog, {
        onEvent: (e) => logLine(`${e.kind} ${e.detail ?? ''}`),
      });
      logLine(r.ok ? `uploaded ${r.bytesSent} bytes` : (r.error ?? 'upload failed'));
    } finally {
      busy = false;
    }
  }

  async function readFromDro() {
    if (!conn) return;
    busy = true;
    logLine('Trigger the DRO program output now…');
    try {
      const r = await receiveProgram(conn.io);
      logLine(r.ok ? r.lines.join('\n') : (r.error ?? 'read failed'));
    } finally {
      busy = false;
    }
  }
</script>

<div class="app">
  <div class="sidebar">
    <h1>ND960post</h1>

    <div class="row" style="margin-bottom:8px">
      <button class:primary={app.mode === 'drill'} onclick={() => (app.mode = 'drill')}>Drill</button>
      <button class:primary={app.mode === 'mill'} onclick={() => (app.mode = 'mill')}>Mill</button>
    </div>

    <input class="file-btn" type="file" accept=".dxf" onchange={onFileChange} />
    {#if app.filename}
      <p class="hint">Loaded: {app.filename}</p>
    {/if}
    {#if app.error}
      <p class="err">{app.error}</p>
    {/if}

    {#if app.mode === 'drill'}
      <h2>Detection</h2>
      <label for="layers">Layers (comma-separated, blank = all)</label>
      <input id="layers" type="text" bind:value={app.layers} placeholder="e.g. HOLES,DRILL" />
      <div class="row">
        <div>
          <label for="minDia">Min &Oslash; (mm)</label>
          <input id="minDia" type="text" bind:value={app.minDia} />
        </div>
        <div>
          <label for="maxDia">Max &Oslash; (mm)</label>
          <input id="maxDia" type="text" bind:value={app.maxDia} />
        </div>
      </div>
      <div class="row">
        <input id="includePoints" type="checkbox" bind:checked={app.includePoints} />
        <label for="includePoints" style="margin:0">Include POINT markers</label>
      </div>
    {/if}

    <h2>Datum</h2>
    <label for="datumKind">Reference</label>
    <select id="datumKind" bind:value={app.datumKind}>
      <option value="origin">DXF origin (0,0)</option>
      <option value="corner">Bounding-box corner</option>
      <option value="hole">Pick a hole</option>
      <option value="point">Explicit point</option>
      <option value="lines">Two-line intersection (probe corner)</option>
    </select>
    {#if app.datumKind === 'corner'}
      <label for="datumCorner">Corner</label>
      <select id="datumCorner" bind:value={app.datumCorner}>
        <option value="bottom-left">Bottom-left</option>
        <option value="bottom-right">Bottom-right</option>
        <option value="top-left">Top-left</option>
        <option value="top-right">Top-right</option>
        <option value="center">Center</option>
      </select>
    {:else if app.datumKind === 'point'}
      <div class="row">
        <div>
          <label for="datumX">X</label>
          <input id="datumX" type="text" bind:value={app.datumX} />
        </div>
        <div>
          <label for="datumY">Y</label>
          <input id="datumY" type="text" bind:value={app.datumY} />
        </div>
      </div>
    {:else if app.datumKind === 'hole'}
      <p class="hint">
        Click a hole in the viewer to set it as datum.
        {#if app.datumHoleId}(selected: {app.datumHoleId}){/if}
      </p>
    {:else if app.datumKind === 'lines'}
      <p class="hint">Click two edges in the viewer; zero lands at their intersection.
        {#if app.datumLineIds.length}({app.datumLineIds.length}/2 picked){/if}</p>
      {#if app.datumLineIds.length === 2 && !app.lineIntersectionPoint}
        <p class="warn">Those edges are parallel — pick two non-parallel edges.</p>
      {/if}
    {/if}

    {#if app.mode === 'mill'}
      <h2>Milling</h2>
      <label for="millSide">Cutter side</label>
      <select id="millSide" value={app.millSide} onchange={(e) => app.setMillSide(e.currentTarget.value as any)}>
        <option value="inside">Inside (pocket)</option>
        <option value="outside">Outside (boss)</option>
        <option value="on-line">On the line (R0)</option>
      </select>
      <label for="millDir">Direction</label>
      <select id="millDir" value={app.millDirection} onchange={(e) => app.setMillDirection(e.currentTarget.value as any)}>
        <option value="forward">Forward</option>
        <option value="reverse">Reverse</option>
      </select>
      <div class="row">
        <div><label for="plungeZ">Plunge Z</label><input id="plungeZ" type="text" bind:value={app.plungeZ} placeholder="e.g. -4" /></div>
        <div><label for="retractZ">Retract Z</label><input id="retractZ" type="text" bind:value={app.retractZ} placeholder="e.g. 2" /></div>
      </div>
      <p class="hint">Click contours in the viewer to add pockets (additive).
        {#if app.selectedContourIds.length}({app.selectedContourIds.length} pocket(s)){/if}</p>
      {#each app.millWarnings as w}<p class="warn">{w}</p>{/each}
      <p class="hint">Set tool radius on the DRO. Verify R+/- with a test cut.</p>

      <table class="mill">
        <thead><tr><th>Axis</th><th>Value</th><th>Inc</th><th>Comp</th><th></th></tr></thead>
        <tbody>
          {#each app.millLines as line, i (i)}
            <tr>
              <td><select bind:value={line.axis}><option>X</option><option>Y</option><option>Z</option></select></td>
              <td><input type="number" step="0.001" bind:value={line.value} /></td>
              <td style="text-align:center"><input type="checkbox" bind:checked={line.incremental} /></td>
              <td>
                <select value={line.comp ?? 'R0'} onchange={(e) => (line.comp = e.currentTarget.value as any)}>
                  <option value="R0">R0</option><option value="R+">R+</option><option value="R-">R-</option>
                </select>
              </td>
              <td class="rowbtns">
                <button onclick={() => app.moveMillLine(i, -1)} title="up">↑</button>
                <button onclick={() => app.moveMillLine(i, 1)} title="down">↓</button>
                <button onclick={() => app.deleteMillLine(i)} title="delete">✕</button>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
      <button onclick={() => app.addMillLine()}>+ Add row</button>
      <button onclick={() => app.clearMill()}>Clear all rows</button>
    {/if}

    {#if app.mode === 'drill'}
      <h2>Ordering</h2>
      <div class="row">
        <input id="groupByDiameter" type="checkbox" bind:checked={app.groupByDiameter} />
        <label for="groupByDiameter" style="margin:0">Group by diameter</label>
      </div>
    {/if}

    <h2>Program</h2>
    <label for="programNumber">Program number</label>
    <input id="programNumber" type="text" bind:value={app.programNumber} />
    <div class="row">
      <input id="incremental" type="checkbox" bind:checked={app.incremental} />
      <label for="incremental" style="margin:0">Incremental (chain) dimensions</label>
    </div>
    <div class="row">
      <input id="axis3" type="checkbox" bind:checked={app.axis3} />
      <label for="axis3" style="margin:0">3-axis (Z depth)</label>
    </div>
    {#if app.axis3}
      <label for="depth">Depth (Z)</label>
      <input id="depth" type="text" bind:value={app.depth} />
    {/if}

    <h2>Export</h2>
    <div class="row">
      <button disabled={app.mode === 'mill' ? app.millLines.length === 0 : !app.plan} onclick={() => download(`${baseName}-pgm.h`, app.activeProgramsText)}>
        Download program (.h)
      </button>
      <button disabled={app.mode === 'mill' ? app.millLines.length === 0 : !app.plan} onclick={() => download(`${baseName}-sheet.md`, app.activeSheet)}>
        Download sheet (.md)
      </button>
    </div>

    <h2>DRO (serial)</h2>
    {#if !supported}
      <p class="hint">Serial upload needs Chrome or Edge (Web Serial). Safari/Firefox can still design &amp; export.</p>
    {:else if !conn}
      <button onclick={connect} disabled={busy}>Connect DRO</button>
    {:else}
      <div class="row">
        <button class="primary" onclick={upload} disabled={busy || (app.mode === 'mill' ? app.millLines.length === 0 : !app.plan)}>Upload (EXT)</button>
        <button onclick={readFromDro} disabled={busy}>Read (FE)</button>
      </div>
      <button onclick={disconnect} disabled={busy}>Disconnect</button>
    {/if}
    {#if serialLog}
      <div class="log">{serialLog}</div>
    {/if}
  </div>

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

  <div class="output">
    <pre class="program">{(app.mode === 'mill' ? app.millLines.length > 0 : !!app.plan) ? app.activeProgramsText : 'Load a DXF file to generate a program.'}</pre>
    <div class="summary">
      {#if !(app.mode === 'mill' ? app.millLines.length > 0 : !!app.plan)}
        <p class="hint">No DXF loaded yet.</p>
      {:else if app.mode === 'mill'}
        <table>
          <tbody>
            <tr><td>File</td><td>{app.filename}</td></tr>
            <tr><td>Datum</td><td>{app.datumDesc}</td></tr>
            <tr><td>Moves</td><td>{app.millLines.length}</td></tr>
            <tr><td>Side</td><td>{app.millSide}</td></tr>
            <tr><td>Programs</td><td>{app.millPrograms.length}</td></tr>
          </tbody>
        </table>
      {:else if app.plan}
        <table>
          <tbody>
            <tr><td>File</td><td>{app.filename}</td></tr>
            <tr><td>Datum</td><td>{app.plan.datumDescription}</td></tr>
            <tr><td>Holes</td><td>{app.plan.holes.length}</td></tr>
            <tr><td>Travel</td><td>{app.plan.travel.toFixed(1)} mm</td></tr>
            <tr><td>Programs</td><td>{app.plan.programs.length}</td></tr>
          </tbody>
        </table>
        <h2>&Oslash; breakdown</h2>
        <table>
          <tbody>
            {#each diaCounts as d (d.dia)}
              <tr><td>&Oslash;{d.dia}</td><td>{d.count}</td></tr>
            {/each}
          </tbody>
        </table>
      {/if}
    </div>
  </div>
</div>
