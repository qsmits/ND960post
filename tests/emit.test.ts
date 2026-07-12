import { describe, it, expect } from 'vitest';
import { formatValue, lineText, beginText, endText, programLineStrings } from '../src/core/emit.js';
import type { Program } from '../src/core/program.js';

describe('formatValue', () => {
  it('always signs and fixes to 3 decimals (MM)', () => {
    expect(formatValue(10, 'MM')).toBe('+10.000');
    expect(formatValue(-1.5, 'MM')).toBe('-1.500');
  });
  it('never emits negative zero', () => {
    expect(formatValue(-0, 'MM')).toBe('+0.000');
    expect(formatValue(-0.0004, 'MM')).toBe('+0.000');
  });
  it('uses 4 decimals for inch', () => {
    expect(formatValue(1, 'INCH')).toBe('+1.0000');
  });
});

describe('lineText (matches hardware capture)', () => {
  it('formats an absolute X positioning line with R0', () => {
    expect(lineText({ kind: 'pos', axis: 'X', value: 10, incremental: false, comp: 'R0' }, 1, 'MM'))
      .toBe('1  X+10.000 R0');
  });
  it('formats a Z line with no comp field (trailing space)', () => {
    expect(lineText({ kind: 'pos', axis: 'Z', value: 0, incremental: false, comp: null }, 99, 'MM'))
      .toBe('99  Z+0.000 ');
  });
  it('uses the I flag for incremental', () => {
    expect(lineText({ kind: 'pos', axis: 'Y', value: 30, incremental: true, comp: 'R0' }, 3, 'MM'))
      .toBe('3 IY+30.000 R0');
  });
  it('formats a STOP line', () => {
    expect(lineText({ kind: 'stop' }, 4, 'MM')).toBe('4 STOP');
  });
});

describe('begin/end', () => {
  const prog: Program = { number: 1, units: 'MM', lines: [] };
  it('BEGIN and END match capture', () => {
    expect(beginText(prog)).toBe('0 BEGIN PGM 1 MM');
    expect(endText(prog, 100)).toBe('100 END PGM 1 MM');
  });
});

describe('programLineStrings', () => {
  const prog: Program = {
    number: 1, units: 'MM',
    lines: [
      { kind: 'pos', axis: 'X', value: 10, incremental: false, comp: 'R0' },
      { kind: 'pos', axis: 'Y', value: 20, incremental: false, comp: 'R0' },
    ],
  };
  it('minimal form: BEGIN + content + END', () => {
    expect(programLineStrings(prog)).toEqual([
      '0 BEGIN PGM 1 MM', '1  X+10.000 R0', '2  Y+20.000 R0', '3 END PGM 1 MM',
    ]);
  });
  it('padded form: fills to 99 lines + END at 100', () => {
    const out = programLineStrings(prog, { pad: true });
    expect(out.length).toBe(101);
    expect(out[3]).toBe('3 STOP');
    expect(out[99]).toBe('99 STOP');
    expect(out[100]).toBe('100 END PGM 1 MM');
  });
});
