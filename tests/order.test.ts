import { describe, it, expect } from 'vitest';
import { orderHoles, travelLength } from '../src/core/order.js';
import type { Hole } from '../src/core/holes.js';

const h = (id: string, x: number, y: number, dia = 6): Hole => ({ id, x, y, dia, layer: '0' });

describe('orderHoles nearest-neighbour', () => {
  it('walks nearest-first from the start point', () => {
    const holes = [h('far', 100, 0), h('near', 5, 0), h('mid', 40, 0)];
    const ordered = orderHoles(holes, { start: { x: 0, y: 0 } });
    expect(ordered.map((o) => o.id)).toEqual(['near', 'mid', 'far']);
  });

  it('reduces travel versus the naive input order', () => {
    const holes = [h('a', 0, 0), h('b', 100, 0), h('c', 10, 0), h('d', 90, 0)];
    const before = travelLength(holes);
    const after = travelLength(orderHoles(holes));
    expect(after).toBeLessThanOrEqual(before);
  });
});

describe('orderHoles group-by-diameter', () => {
  it('groups by diameter ascending, nearest-neighbour within group', () => {
    const holes = [
      h('big1', 0, 0, 10), h('small1', 1, 0, 3), h('big2', 2, 0, 10), h('small2', 3, 0, 3),
    ];
    const ordered = orderHoles(holes, { groupByDiameter: true, start: { x: 0, y: 0 } });
    // all Ø3 before all Ø10
    const dias = ordered.map((o) => o.dia);
    expect(dias).toEqual([3, 3, 10, 10]);
  });
});
