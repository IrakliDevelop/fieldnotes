import { describe, expect, it } from 'vitest';
import type { Bounds, Point } from '../core/types';
import type { ArrowFixedSegment } from './types';
import { buildAuthoredElbowPath, routeElbowArrow } from './elbow-routing';

describe('routeElbowArrow', () => {
  it('routes an automatic Z gap around its blocked authored corner', () => {
    const route = routeElbowArrow(
      { from: { x: 120, y: 220 }, to: { x: 560, y: 300 }, width: 4 },
      null,
      null,
      [{ x: 300, y: 180, w: 90, h: 80 }],
    );
    const inflated = { x: 286, y: 166, w: 118, h: 108 };

    expect(route.points).not.toContainEqual({ x: 340, y: 220 });
    for (let index = 1; index < route.points.length; index += 1) {
      const from = route.points[index - 1];
      const to = route.points[index];
      if (!from || !to) throw new Error('expected route segment');
      if (from.x === to.x)
        expect(from.x <= inflated.x || from.x >= inflated.x + inflated.w).toBe(true);
      else expect(from.y <= inflated.y || from.y >= inflated.y + inflated.h).toBe(true);
    }
  });

  it('routes around a blocking rectangle without diagonal segments', () => {
    const route = routeElbowArrow({ from: { x: 0, y: 0 }, to: { x: 100, y: 0 } }, null, null, [
      { x: 40, y: -10, w: 20, h: 20 },
    ]);

    expect(route.points).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: -22 },
      { x: 100, y: -22 },
      { x: 100, y: 0 },
    ]);
    expect(route.segments).toEqual([{}, {}, {}]);
  });

  it('trims the first and last segments at bound-element edges', () => {
    expect(
      routeElbowArrow(
        { from: { x: 0, y: 0 }, to: { x: 100, y: 0 } },
        { x: -10, y: -10, w: 20, h: 20 },
        { x: 90, y: -10, w: 20, h: 20 },
        [],
      ).points,
    ).toEqual([
      { x: 10, y: 0 },
      { x: 90, y: 0 },
    ]);
  });

  it('removes a port-trimmed segment that collapses at its join', () => {
    expect(
      routeElbowArrow(
        { from: { x: 0, y: 0 }, to: { x: 5, y: 0 } },
        { x: -10, y: -10, w: 20, h: 20 },
        null,
        [],
      ),
    ).toEqual({ points: [{ x: 5, y: 0 }], segments: [] });
  });

  it('keeps plain trimmed ends and ends outside their bounds unchanged', () => {
    expect(
      routeElbowArrow(
        { from: { x: 0, y: 0 }, to: { x: 200, y: 100 } },
        { x: -20, y: -20, w: 40, h: 40 },
        { x: 180, y: 80, w: 40, h: 40 },
        [],
      ),
    ).toEqual({
      points: [
        { x: 20, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
        { x: 180, y: 100 },
      ],
      segments: [{}, {}, {}],
    });
    expect(
      routeElbowArrow(
        { from: { x: 0, y: 0 }, to: { x: 100, y: 0 } },
        { x: 30, y: -10, w: 20, h: 20 },
        { x: 200, y: -10, w: 20, h: 20 },
        [],
      ).points,
    ).toEqual([
      { x: 0, y: 0 },
      { x: 100, y: 0 },
    ]);
  });

  it('ends on the target border when the route turns inside the target', () => {
    expect(
      routeElbowArrow(
        { from: { x: 0, y: 0 }, to: { x: 40, y: 100 } },
        null,
        { x: -20, y: 45, w: 120, h: 110 },
        [],
      ),
    ).toEqual({
      points: [
        { x: 0, y: 0 },
        { x: 0, y: 45 },
      ],
      segments: [{}],
    });
  });

  it('starts on the source border when the route turns inside the source', () => {
    expect(
      routeElbowArrow(
        { from: { x: 0, y: 0 }, to: { x: 40, y: 100 } },
        { x: -60, y: -55, w: 120, h: 110 },
        null,
        [],
      ),
    ).toEqual({
      points: [
        { x: 40, y: 55 },
        { x: 40, y: 100 },
      ],
      segments: [{}],
    });
  });

  it('keeps the fixed segment between two ends that turn inside their shapes', () => {
    expect(
      routeElbowArrow(
        { from: { x: 0, y: 0 }, to: { x: 100, y: 100 }, fixedSegments: [{ axis: 'y', value: 50 }] },
        { x: -60, y: -60, w: 120, h: 120 },
        { x: 70, y: 40, w: 60, h: 120 },
        [],
      ),
    ).toEqual({
      points: [
        { x: 60, y: 50 },
        { x: 70, y: 50 },
      ],
      segments: [{ fixedIndex: 0 }],
    });
  });

  it('keeps the start on the source border when a fixed segment leaves the source', () => {
    expect(
      routeElbowArrow(
        { from: { x: 0, y: 0 }, to: { x: 100, y: 100 }, fixedSegments: [{ axis: 'y', value: 30 }] },
        { x: -40, y: -40, w: 80, h: 80 },
        null,
        [],
      ),
    ).toEqual({
      points: [
        { x: 40, y: 30 },
        { x: 100, y: 30 },
        { x: 100, y: 100 },
      ],
      segments: [{ fixedIndex: 0 }, {}],
    });
  });

  it.each([
    {
      fromBounds: null,
      points: [
        { x: 0, y: 0 },
        { x: 0, y: -22 },
        { x: 80, y: -22 },
      ],
      segments: [{}, {}],
    },
    {
      fromBounds: { x: -20, y: -30, w: 40, h: 60 },
      points: [
        { x: 20, y: -22 },
        { x: 80, y: -22 },
      ],
      segments: [{}],
    },
  ])(
    'keeps ends on their borders when an obstacle forces turns inside the shapes',
    ({ fromBounds, points, segments }) => {
      expect(
        routeElbowArrow(
          { from: { x: 0, y: 0 }, to: { x: 100, y: 0 } },
          fromBounds,
          { x: 80, y: -30, w: 40, h: 60 },
          [{ x: 40, y: -10, w: 20, h: 20 }],
        ),
      ).toEqual({ points, segments });
    },
  );

  it.each([
    {
      name: 'a source corner inside the target',
      arrow: { from: { x: 0, y: 0 }, to: { x: 60, y: 40 } },
      fromBounds: { x: -50, y: -50, w: 100, h: 100 },
      toBounds: { x: 20, y: 0, w: 80, h: 80 },
      points: [
        { x: 30, y: 0 },
        { x: 30, y: 40 },
      ],
    },
    {
      name: 'stacked boxes',
      arrow: { from: { x: 50, y: 30 }, to: { x: 80, y: 80 } },
      fromBounds: { x: 0, y: 0, w: 100, h: 60 },
      toBounds: { x: 30, y: 50, w: 100, h: 60 },
      points: [
        { x: 50, y: 55 },
        { x: 80, y: 55 },
      ],
    },
    {
      name: 'a 30 by 40 overlap',
      arrow: { from: { x: 50, y: 50 }, to: { x: 120, y: 110 } },
      fromBounds: { x: 0, y: 0, w: 100, h: 100 },
      toBounds: { x: 70, y: 60, w: 100, h: 100 },
      points: [
        { x: 85, y: 50 },
        { x: 85, y: 110 },
      ],
    },
    {
      name: 'a 10 px diagonal overlap',
      arrow: { from: { x: 50, y: 50 }, to: { x: 140, y: 140 } },
      fromBounds: { x: 0, y: 0, w: 100, h: 100 },
      toBounds: { x: 90, y: 90, w: 100, h: 100 },
      points: [
        { x: 95, y: 50 },
        { x: 95, y: 140 },
      ],
    },
  ])('trims only the end segments between overlapping shapes: $name', (example) => {
    expect(routeElbowArrow(example.arrow, example.fromBounds, example.toBounds, [])).toEqual({
      points: example.points,
      segments: [{}],
    });
  });

  it('is never shorter than the end-segment trim unless an end left the inside of its shape', () => {
    let seed = 0x5eed;
    const random = (): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    const box = (): Bounds => ({
      x: random() * 300,
      y: random() * 300,
      w: 10 + random() * 200,
      h: 10 + random() * 200,
    });
    const centre = (b: Bounds): Point => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
    const strictlyInside = (b: Bounds, p: Point): boolean =>
      p.x > b.x && p.x < b.x + b.w && p.y > b.y && p.y < b.y + b.h;
    const length = (points: readonly Point[]): number =>
      points.reduce((sum, point, index) => {
        const previous = points[index - 1];
        return previous ? sum + Math.hypot(point.x - previous.x, point.y - previous.y) : sum;
      }, 0);
    // The trim before polyline cuts: clip only the first and the last segment at the box.
    const clip = (end: Point, join: Point, b: Bounds): Point => {
      if (!(end.x >= b.x && end.x <= b.x + b.w && end.y >= b.y && end.y <= b.y + b.h)) return end;
      const dx = join.x - end.x;
      const dy = join.y - end.y;
      let tx = Infinity;
      if (dx !== 0) tx = ((dx > 0 ? b.x + b.w : b.x) - end.x) / dx;
      let ty = Infinity;
      if (dy !== 0) ty = ((dy > 0 ? b.y + b.h : b.y) - end.y) / dy;
      const t = Math.min(1, tx, ty);
      return { x: end.x + dx * t, y: end.y + dy * t };
    };
    let overlapping = 0;
    for (let run = 0; run < 2000; run += 1) {
      const fromBounds = box();
      const toBounds = box();
      const arrow = { from: centre(fromBounds), to: centre(toBounds) };
      const authored = buildAuthoredElbowPath(arrow).points;
      const first = authored[0];
      const second = authored[1];
      if (!first || !second) continue;
      const old = [...authored];
      old[0] = clip(first, second, fromBounds);
      const last = old.at(-1);
      const penultimate = old.at(-2);
      if (!last || !penultimate) continue;
      old[old.length - 1] = clip(last, penultimate, toBounds);
      if (
        fromBounds.x < toBounds.x + toBounds.w &&
        toBounds.x < fromBounds.x + fromBounds.w &&
        fromBounds.y < toBounds.y + toBounds.h &&
        toBounds.y < fromBounds.y + fromBounds.h
      )
        overlapping += 1;

      const route = routeElbowArrow(arrow, fromBounds, toBounds, []).points;
      const start = route[0];
      const end = route.at(-1);
      const oldStart = old[0];
      const oldEnd = old.at(-1);
      if (!start || !end || !oldStart || !oldEnd) throw new Error('expected route ends');
      if (length(route) >= length(old) - 1e-9) continue;
      const inShape = (p: Point): boolean =>
        strictlyInside(fromBounds, p) || strictlyInside(toBounds, p);
      const left =
        (strictlyInside(fromBounds, oldStart) || strictlyInside(toBounds, oldEnd)) &&
        !inShape(start) &&
        !inShape(end);
      expect({ run, left }).toEqual({ run, left: true });
    }
    expect(overlapping).toBeGreaterThan(200);
    expect(overlapping).toBeLessThan(1800);
  });

  it.each([
    { name: 'unrotated', rotation: 0, end: { x: 0, y: 100 - 55 / 3 } },
    { name: 'a quarter turn', rotation: Math.PI / 2, end: { x: 0, y: 100 - 60 * (1 - 40 / 55) } },
  ])('ends a route on the outline of a $name diamond target', ({ rotation, end }) => {
    const route = routeElbowArrow(
      { from: { x: 0, y: 0 }, to: { x: 40, y: 100 }, fixedSegments: [{ axis: 'x', value: 0 }] },
      null,
      { x: -20, y: 45, w: 120, h: 110, diamond: { rotation } },
      [],
    );
    expect(route.points).toHaveLength(2);
    expect(route.points[0]).toEqual({ x: 0, y: 0 });
    expect(route.points[1]?.x).toBeCloseTo(end.x, 9);
    expect(route.points[1]?.y).toBeCloseTo(end.y, 9);
    expect(route.segments).toEqual([{ fixedIndex: 0 }]);
  });

  it('cuts a zero-height diamond as its box', () => {
    expect(
      routeElbowArrow(
        { from: { x: 50, y: 0 }, to: { x: 200, y: 0 } },
        { x: 0, y: 0, w: 100, h: 0, diamond: { rotation: 0.3 } },
        null,
        [],
      ).points,
    ).toEqual([
      { x: 100, y: 0 },
      { x: 200, y: 0 },
    ]);
  });

  it('ends a centre-line arrival on the diamond corner', () => {
    const route = routeElbowArrow(
      { from: { x: -100, y: 100 }, to: { x: 40, y: 100 } },
      null,
      { x: -20, y: 45, w: 120, h: 110, diamond: { rotation: 0 } },
      [],
    );
    expect(route.points).toHaveLength(2);
    expect(route.points[0]).toEqual({ x: -100, y: 100 });
    expect(route.points[1]?.x).toBeCloseTo(-20, 9);
    expect(route.points[1]?.y).toBe(100);
  });

  it('keeps a truly coincident route empty', () => {
    expect(routeElbowArrow({ from: { x: -3, y: 4 }, to: { x: -3, y: 4 } }, null, null, [])).toEqual(
      { points: [{ x: -3, y: 4 }], segments: [] },
    );
  });

  it('keeps every route over generated layouts', async () => {
    let seed = 1;
    const int = (n: number): number => {
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
      return seed % n;
    };
    let routes = '';
    let detoured = 0;
    for (let layout = 0; layout < 2_000; layout += 1) {
      const step = layout % 2 === 0 ? 20 : 1;
      const coord = (range: number): number => int(range / step) * step;
      const box = (): Bounds => ({
        x: coord(800),
        y: coord(600),
        w: 20 + coord(100) * 2,
        h: 20 + coord(60) * 2,
      });
      const center = (bounds: Bounds): Point => ({
        x: bounds.x + bounds.w / 2,
        y: bounds.y + bounds.h / 2,
      });
      const fromBounds = int(6) === 0 ? null : box();
      const toBounds = int(6) === 0 ? null : box();
      const from = fromBounds ? center(fromBounds) : { x: coord(800), y: coord(600) };
      const to = toBounds ? center(toBounds) : { x: coord(800), y: coord(600) };
      const fixedSegments: ArrowFixedSegment[] = [];
      if (int(5) === 0)
        for (let index = int(2); index >= 0; index -= 1)
          fixedSegments.push(
            int(2) === 0 ? { axis: 'x', value: coord(800) } : { axis: 'y', value: coord(600) },
          );
      const obstacles = Array.from({ length: int(33) }, box);
      const arrow = { from, to, width: 1 + int(4), fixedSegments };
      const route = JSON.stringify(routeElbowArrow(arrow, fromBounds, toBounds, obstacles));
      if (route !== JSON.stringify(routeElbowArrow(arrow, fromBounds, toBounds, []))) detoured += 1;
      routes += route;
    }

    expect(detoured).toBeGreaterThanOrEqual(300);
    // Digest of the routes from the search before it was sped up.
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(routes));
    const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0'));
    expect(hex.join('')).toBe('7d8a816dc6cbcdf2ce066219ce44c7e440c1f21093db3e50729b49fd8e355cce');
  }, 30_000);
});

describe('buildAuthoredElbowPath', () => {
  it('uses a horizontal-first Z on a distance tie and a straight path for collinear endpoints', () => {
    expect(buildAuthoredElbowPath({ from: { x: 0, y: 0 }, to: { x: 100, y: 100 } }).points).toEqual(
      [
        { x: 0, y: 0 },
        { x: 50, y: 0 },
        { x: 50, y: 100 },
        { x: 100, y: 100 },
      ],
    );
    expect(buildAuthoredElbowPath({ from: { x: 0, y: 0 }, to: { x: 100, y: 0 } }).points).toEqual([
      { x: 0, y: 0 },
      { x: 100, y: 0 },
    ]);
  });

  it('uses a vertical-first Z when the vertical distance is greater', () => {
    expect(buildAuthoredElbowPath({ from: { x: 0, y: 0 }, to: { x: 50, y: 100 } })).toEqual({
      points: [
        { x: 0, y: 0 },
        { x: 0, y: 50 },
        { x: 50, y: 50 },
        { x: 50, y: 100 },
      ],
      segments: [{}, {}, {}],
    });
  });

  it('constructs and tags a single horizontal fixed segment', () => {
    expect(
      buildAuthoredElbowPath({
        from: { x: 0, y: 0 },
        to: { x: 100, y: 100 },
        fixedSegments: [{ axis: 'y', value: 30 }],
      }),
    ).toEqual({
      points: [
        { x: 0, y: 0 },
        { x: 0, y: 30 },
        { x: 100, y: 30 },
        { x: 100, y: 100 },
      ],
      segments: [{}, { fixedIndex: 0 }, {}],
    });
  });

  it('keeps fixed axis tags while constructing perpendicular and parallel constraints', () => {
    const route = buildAuthoredElbowPath({
      from: { x: 0, y: 0 },
      to: { x: 120, y: 120 },
      fixedSegments: [
        { axis: 'x', value: 10 },
        { axis: 'x', value: 20 },
        { axis: 'y', value: 70 },
      ],
    });

    expect(route.points).toEqual([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 40 },
      { x: 20, y: 40 },
      { x: 20, y: 70 },
      { x: 120, y: 70 },
      { x: 120, y: 120 },
    ]);
    expect(route.segments).toEqual([
      {},
      { fixedIndex: 0 },
      {},
      { fixedIndex: 1 },
      { fixedIndex: 2 },
      {},
    ]);
  });

  it('deduplicates a zero-length fixed segment without dropping its document constraint', () => {
    const route = buildAuthoredElbowPath({
      from: { x: 0, y: 0 },
      to: { x: 100, y: 100 },
      fixedSegments: [{ axis: 'x', value: 0 }],
    });

    expect(route.points).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: 100 },
      { x: 100, y: 100 },
    ]);
    expect(route.segments).toEqual([{ fixedIndex: 0 }, {}]);
  });
});

describe('routeElbowArrow constraints', () => {
  it('keeps fixed segment tags deterministic', () => {
    const arrow = {
      from: { x: 0, y: 0 },
      to: { x: 100, y: 100 },
      fixedSegments: [
        { axis: 'x' as const, value: 30 },
        { axis: 'y' as const, value: 40 },
      ],
    };
    const first = routeElbowArrow(arrow, null, null, []);

    expect(first).toEqual({
      points: [
        { x: 0, y: 0 },
        { x: 30, y: 0 },
        { x: 30, y: 40 },
        { x: 100, y: 40 },
        { x: 100, y: 100 },
      ],
      segments: [{}, { fixedIndex: 0 }, { fixedIndex: 1 }, {}],
    });
    expect(routeElbowArrow(arrow, null, null, [])).toEqual(first);
  });

  it('falls back to the authored path when the graph exceeds its axis bound', () => {
    const obstacles = Array.from({ length: 70 }, (_, index) => ({
      x: index * 2,
      y: index * 2,
      w: 1,
      h: 1,
    }));

    expect(
      routeElbowArrow(
        {
          from: { x: 0, y: 0 },
          to: { x: 100, y: 100 },
          fixedSegments: [
            { axis: 'x', value: 20 },
            { axis: 'y', value: 30 },
          ],
        },
        null,
        null,
        obstacles,
      ),
    ).toEqual({
      points: [
        { x: 0, y: 0 },
        { x: 20, y: 0 },
        { x: 20, y: 30 },
        { x: 100, y: 30 },
        { x: 100, y: 100 },
      ],
      segments: [{}, { fixedIndex: 0 }, { fixedIndex: 1 }, {}],
    });
  });

  it('routes a negative-coordinate constrained gap around an obstacle', () => {
    expect(
      routeElbowArrow(
        {
          from: { x: -100, y: -100 },
          to: { x: 100, y: 100 },
          fixedSegments: [{ axis: 'x', value: -50 }],
        },
        null,
        null,
        [{ x: 0, y: 80, w: 20, h: 40 }],
      ),
    ).toEqual({
      points: [
        { x: -100, y: -100 },
        { x: -50, y: -100 },
        { x: -50, y: 100 },
        { x: -50, y: 68 },
        { x: 100, y: 68 },
        { x: 100, y: 100 },
      ],
      segments: [{}, { fixedIndex: 0 }, {}, {}, {}],
    });
  });
});
