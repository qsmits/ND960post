#!/usr/bin/env -S npx tsx
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { Command } from 'commander';
import { parseDxf } from './dxf/parse.js';
import { detectHoles, diameters } from './core/holes.js';
import { plan, type PlanOptions } from './core/pipeline.js';
import type { Datum } from './core/datum.js';
import { programText } from './core/emit.js';
import { drillingSheet } from './core/sheet.js';
import { decodeDump } from './serial/blockwise.js';
import { openSerial } from './serial/port.js';
import { sendProgram, receiveProgram } from './serial/transfer.js';

const program = new Command();
program
  .name('nd960post')
  .description('Turn a 2D DXF hole pattern into a Heidenhain ND960 drilling program + sheet, over RS-232.')
  .version('0.1.0');

function loadDxf(path: string) {
  const text = readFileSync(path, 'utf8');
  return parseDxf(basename(path), text);
}

function parseDatum(spec: string | undefined): Datum {
  if (!spec || spec === 'origin') return { kind: 'origin' };
  if (spec.startsWith('hole:')) return { kind: 'hole', holeId: spec.slice(5) };
  if (['bottom-left', 'bottom-right', 'top-left', 'top-right', 'center'].includes(spec)) {
    return { kind: 'corner', corner: spec as never };
  }
  const m = /^(-?[\d.]+),(-?[\d.]+)$/.exec(spec);
  if (m) return { kind: 'point', at: { x: Number(m[1]), y: Number(m[2]) } };
  throw new Error(`invalid --datum '${spec}' (use origin | bottom-left | ... | center | hole:<id> | x,y)`);
}

type CliOpts = {
  layers?: string;
  minDia?: string;
  maxDia?: string;
  points?: boolean;
  pointDia?: string;
  datum?: string;
  group?: boolean;
  incremental?: boolean;
  startNumber?: string;
  pad?: boolean;
};

function planOptions(o: CliOpts): PlanOptions {
  return {
    detect: {
      layers: o.layers ? o.layers.split(',').map((s) => s.trim()) : undefined,
      minDia: o.minDia != null ? Number(o.minDia) : undefined,
      maxDia: o.maxDia != null ? Number(o.maxDia) : undefined,
      includePoints: !!o.points,
      pointDia: o.pointDia != null ? Number(o.pointDia) : undefined,
    },
    datum: parseDatum(o.datum),
    order: { groupByDiameter: !!o.group },
    build: {
      incremental: !!o.incremental,
      startNumber: o.startNumber != null ? Number(o.startNumber) : undefined,
    },
  };
}

function addPipelineOpts(cmd: Command): Command {
  return cmd
    .option('--layers <names>', 'comma-separated layer names to include')
    .option('--min-dia <mm>', 'ignore circles smaller than this diameter')
    .option('--max-dia <mm>', 'ignore circles larger than this diameter (e.g. the outline)')
    .option('--points', 'also treat DXF POINT markers as holes')
    .option('--point-dia <mm>', 'diameter to assign POINT-marker holes')
    .option('--datum <spec>', 'datum: origin | bottom-left | bottom-right | top-left | top-right | center | hole:<id> | x,y', 'origin')
    .option('--group', 'order holes in diameter groups (fewer drill changes)')
    .option('--incremental', 'emit incremental (chain) dimensions instead of absolute')
    .option('--start-number <n>', 'first ND960 program number', '1');
}

program.command('parse')
  .description('parse a DXF and report detected holes')
  .argument('<dxf>', 'path to .dxf file')
  .option('--layers <names>', 'comma-separated layer names to include')
  .option('--min-dia <mm>', 'ignore circles below this diameter')
  .option('--max-dia <mm>', 'ignore circles above this diameter')
  .option('--points', 'also treat POINT markers as holes')
  .action((dxf: string, o: CliOpts) => {
    const doc = loadDxf(dxf);
    const holes = detectHoles(doc, {
      layers: o.layers ? o.layers.split(',').map((s) => s.trim()) : undefined,
      minDia: o.minDia != null ? Number(o.minDia) : undefined,
      maxDia: o.maxDia != null ? Number(o.maxDia) : undefined,
      includePoints: !!o.points,
    });
    console.log(`file: ${doc.filename}  units: ${doc.units ?? 'assumed mm'}`);
    console.log(`entities: ${doc.entities.length}, holes: ${holes.length}`);
    console.log(`diameters (mm): ${diameters(holes).map((d) => d.toFixed(3)).join(', ') || '—'}`);
    if (doc.skipped.length) {
      console.log('skipped:', doc.skipped.map((s) => `${s.type}×${s.count}`).join(', '));
    }
  });

addPipelineOpts(program.command('emit')
  .description('build ND960 program(s) from a DXF and print/save Klartext')
  .argument('<dxf>', 'path to .dxf file')
  .option('--pad', 'pad to the full 99-line table (as the DRO stores it)')
  .option('--out <dir>', 'write .h program file(s) + sheet to this directory'))
  .action((dxf: string, o: CliOpts & { out?: string }) => {
    const doc = loadDxf(dxf);
    const p = plan(doc, planOptions(o));
    console.error(`# ${p.holes.length} holes, datum: ${p.datumDescription}, ${p.programs.length} program(s), travel ≈ ${p.travel.toFixed(1)} mm`);
    const base = basename(dxf, extname(dxf));
    if (o.out) {
      mkdirSync(o.out, { recursive: true });
      for (const prog of p.programs) {
        const name = join(o.out, `${base}-pgm${prog.number}.h`);
        writeFileSync(name, programText(prog, { pad: !!o.pad }));
        console.error(`wrote ${name}`);
      }
      const sheetName = join(o.out, `${base}-sheet.md`);
      writeFileSync(sheetName, drillingSheet(p.holes, { title: base, datum: p.datumDescription }));
      console.error(`wrote ${sheetName}`);
    } else {
      for (const prog of p.programs) process.stdout.write(programText(prog, { pad: !!o.pad }));
    }
  });

addPipelineOpts(program.command('sheet')
  .description('build a printable drilling sheet from a DXF')
  .argument('<dxf>', 'path to .dxf file')
  .option('--out <file>', 'write sheet markdown to this file'))
  .action((dxf: string, o: CliOpts & { out?: string }) => {
    const doc = loadDxf(dxf);
    const p = plan(doc, planOptions(o));
    const base = basename(dxf, extname(dxf));
    const md = drillingSheet(p.holes, { title: base, datum: p.datumDescription });
    if (o.out) { writeFileSync(o.out, md); console.error(`wrote ${o.out}`); }
    else process.stdout.write(md);
  });

program.command('decode')
  .description('decode a captured raw program dump (.bin) into its lines')
  .argument('<bin>', 'path to captured raw bytes')
  .action((bin: string) => {
    const raw = new Uint8Array(readFileSync(bin));
    const d = decodeDump(raw);
    console.log(`program number: ${d.number ?? '?'}  BCC all-ok: ${d.allBccOk}`);
    d.lines.forEach((l) => console.log(l));
  });

program.command('probe')
  .description('link check: send Ctrl-B and print the DRO position reply')
  .requiredOption('--port <path>', 'serial device, e.g. /dev/cu.usbserial-XXXX')
  .option('--baud <n>', 'baud rate', '9600')
  .action(async (o: { port: string; baud: string }) => {
    const s = await openSerial(o.port, { baudRate: Number(o.baud) });
    try {
      const reply = await s.probe();
      process.stdout.write(Buffer.from(reply).toString('latin1'));
      if (reply.length === 0) console.error('(no reply — check baud/cabling/arming)');
    } finally { await s.close(); }
  });

program.command('read')
  .description('receive a program the DRO outputs (arm PGM→MOD→output on the DRO)')
  .requiredOption('--port <path>', 'serial device')
  .option('--baud <n>', 'baud rate', '9600')
  .option('--out <file>', 'also save the raw bytes')
  .action(async (o: { port: string; baud: string; out?: string }) => {
    const s = await openSerial(o.port, { baudRate: Number(o.baud) });
    try {
      console.error('waiting for the DRO output — trigger it now…');
      const r = await receiveProgram(s.io);
      if (!r.ok) { console.error(`failed: ${r.error}`); process.exitCode = 1; return; }
      console.error(`program ${r.number ?? '?'}  BCC all-ok: ${r.allBccOk}`);
      r.lines.forEach((l) => console.log(l));
      if (o.out) { writeFileSync(o.out, Buffer.from(r.raw)); console.error(`saved raw → ${o.out}`); }
    } finally { await s.close(); }
  });

addPipelineOpts(program.command('write')
  .description('upload a program to the DRO over EXT mode (set DRO import protocol to EXT)')
  .argument('<dxf>', 'path to .dxf file')
  .requiredOption('--port <path>', 'serial device')
  .option('--baud <n>', 'baud rate', '9600')
  .option('--program-index <i>', 'which built program to upload (1-based)', '1')
  .option('--yes', 'skip the safety confirmation'))
  .action(async (dxf: string, o: CliOpts & { port: string; baud: string; programIndex: string; yes?: boolean }) => {
    const doc = loadDxf(dxf);
    // Upload targets the DRO's single program store — read-in expects the program
    // number to match the DRO's active program (0). A mismatch gives FORMAATFOUT.
    const wopts = planOptions(o);
    wopts.build = { ...wopts.build, startNumber: 0 };
    const p = plan(doc, wopts);
    const idx = Number(o.programIndex) - 1;
    const prog = p.programs[idx];
    if (!prog) { console.error(`no program at index ${o.programIndex} (have ${p.programs.length})`); process.exitCode = 1; return; }
    if (!o.yes) {
      console.error(`About to upload program ${prog.number} (${prog.lines.length} lines) to the DRO on ${o.port}.`);
      console.error('On the DRO: set the import protocol to EXT, then arm read-in (INGAVE AKTIEF).');
      console.error('This OVERWRITES the DRO program. Re-run with --yes; the tool waits for the DRO\'s XON.');
      return;
    }
    const s = await openSerial(o.port, { baudRate: Number(o.baud) });
    try {
      console.error('Waiting for the DRO XON — arm read-in (EXT) now if you haven\'t…');
      const r = await sendProgram(s.io, prog, {
        onEvent: (e) => console.error(`  [${e.kind}] ${e.detail ?? ''}`),
      });
      if (r.ok) console.error(`uploaded ${r.bytesSent} bytes. The DRO should have committed — verify (read back to confirm).`);
      else { console.error(`upload failed: ${r.error}`); process.exitCode = 1; }
    } finally { await s.close(); }
  });

program.parseAsync(process.argv).catch((e) => {
  console.error(String(e instanceof Error ? e.message : e));
  process.exitCode = 1;
});
