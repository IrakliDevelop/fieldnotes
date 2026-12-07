import { describe, expect, it } from 'vitest';
import { createClipRunner } from './runner';
import type { Clip, OverlayHost, WorldRect } from './runner';

function setup(opts: { maxClips?: number; visible?: WorldRect } = {}) {
  let time = 0;
  let enabled = true;
  const counts = { register: 0, unregister: 0, request: 0, save: 0, restore: 0 };
  let draw: ((ctx: CanvasRenderingContext2D) => void) | undefined;
  const host: OverlayHost = {
    registerOverlay(fn) {
      counts.register++;
      draw = fn;
      return () => {
        counts.unregister++;
      };
    },
    requestOverlayRender() {
      counts.request++;
    },
  };
  const visible = opts.visible;
  if (visible) host.getVisibleRect = () => visible;
  const ctx = {
    save: () => counts.save++,
    restore: () => counts.restore++,
  } as unknown as CanvasRenderingContext2D;
  const runner = createClipRunner(host, {
    now: () => time,
    enabled: () => enabled,
    maxClips: opts.maxClips,
  });
  return {
    runner,
    counts,
    advance: (ms: number) => (time += ms),
    setEnabled: (v: boolean) => (enabled = v),
    frame: () => draw?.(ctx),
  };
}

function clip(duration: number, bounds?: WorldRect) {
  const calls: number[] = [];
  const c: Clip = { duration, bounds, draw: (_ctx, elapsed) => calls.push(elapsed) };
  return { c, calls };
}

describe('createClipRunner', () => {
  it('expires a finished clip without drawing it and stops requesting frames', () => {
    const t = setup();
    const a = clip(100);
    t.runner.play(a.c);
    expect(t.counts.request).toBe(1);
    t.advance(40);
    t.frame();
    expect(a.calls).toEqual([40]);
    expect(t.counts.request).toBe(2);
    t.advance(60);
    t.frame();
    expect(t.runner.active()).toBe(0);
    expect(a.calls).toEqual([40]);
    expect(t.counts.request).toBe(2);
    t.frame();
    expect(t.counts.request).toBe(2);
  });

  it('draws simultaneous clips each with its own elapsed time', () => {
    const t = setup();
    const a = clip(1000);
    const b = clip(1000);
    t.runner.play(a.c);
    t.advance(30);
    t.runner.play(b.c);
    t.advance(20);
    t.frame();
    expect(a.calls).toEqual([50]);
    expect(b.calls).toEqual([20]);
  });

  it('drops the oldest clip when a ninth is played', () => {
    const t = setup();
    const clips = Array.from({ length: 9 }, () => clip(1000));
    for (const { c } of clips) t.runner.play(c);
    expect(t.runner.active()).toBe(8);
    t.frame();
    expect(clips[0]?.calls).toEqual([]);
    expect(clips[1]?.calls).toEqual([0]);
    expect(clips[8]?.calls).toEqual([0]);
  });

  it('replaces only the clip with the same key', () => {
    const t = setup();
    const a = clip(1000);
    const b = clip(1000);
    const c = clip(1000);
    t.runner.play(a.c, 'x');
    t.runner.play(b.c, 'y');
    t.runner.play(c.c, 'x');
    expect(t.runner.active()).toBe(2);
    t.frame();
    expect(a.calls).toEqual([]);
    expect(b.calls).toEqual([0]);
    expect(c.calls).toEqual([0]);
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])('ignores duration %s', (duration) => {
    const t = setup();
    t.runner.play(clip(duration).c);
    expect(t.runner.active()).toBe(0);
    expect(t.counts.register).toBe(0);
    expect(t.counts.request).toBe(0);
  });

  it('drops a throwing clip, keeps siblings drawing, and balances save and restore', () => {
    const t = setup();
    const a = clip(1000);
    const b = clip(1000);
    t.runner.play(a.c);
    t.runner.play({
      duration: 1000,
      draw: () => {
        throw new Error('boom');
      },
    });
    t.runner.play(b.c);
    t.frame();
    expect(t.runner.active()).toBe(2);
    expect(a.calls).toEqual([0]);
    expect(b.calls).toEqual([0]);
    expect(t.counts.save).toBe(3);
    expect(t.counts.restore).toBe(3);
  });

  it('expires everything in one draw after a long gap', () => {
    const t = setup();
    t.runner.play(clip(100).c);
    t.runner.play(clip(500).c);
    t.advance(60_000);
    const before = t.counts.request;
    t.frame();
    expect(t.runner.active()).toBe(0);
    t.frame();
    expect(t.counts.request).toBe(before);
  });

  it('cancel and clear each request one clearing pass; a second cancel does nothing', () => {
    const t = setup();
    const cancel = t.runner.play(clip(1000).c);
    t.runner.play(clip(1000).c);
    t.runner.play(clip(1000).c);
    const before = t.counts.request;
    cancel();
    expect(t.runner.active()).toBe(2);
    expect(t.counts.request).toBe(before + 1);
    cancel();
    expect(t.counts.request).toBe(before + 1);
    t.runner.clear();
    expect(t.runner.active()).toBe(0);
    expect(t.counts.request).toBe(before + 2);
    t.runner.clear();
    expect(t.counts.request).toBe(before + 2);
  });

  it('ignores play while disabled and drops clips once disabled mid-play', () => {
    const t = setup();
    t.setEnabled(false);
    t.runner.play(clip(1000).c);
    expect(t.runner.active()).toBe(0);
    expect(t.counts.register).toBe(0);
    t.setEnabled(true);
    const a = clip(1000);
    t.runner.play(a.c);
    t.setEnabled(false);
    const before = t.counts.request;
    t.frame();
    expect(t.runner.active()).toBe(0);
    expect(a.calls).toEqual([]);
    expect(t.counts.request).toBe(before);
  });

  it('skips drawing offscreen clips but keeps them until expiry', () => {
    const t = setup({ visible: { x: 0, y: 0, w: 100, h: 100 } });
    const off = clip(100, { x: 500, y: 500, w: 10, h: 10 });
    const on = clip(100, { x: 90, y: 90, w: 20, h: 20 });
    t.runner.play(off.c);
    t.runner.play(on.c);
    t.advance(50);
    t.frame();
    expect(off.calls).toEqual([]);
    expect(on.calls).toEqual([50]);
    expect(t.runner.active()).toBe(2);
    t.advance(50);
    t.frame();
    expect(t.runner.active()).toBe(0);
  });

  it('dispose unregisters once and later plays are no-ops', () => {
    const t = setup();
    t.runner.play(clip(1000).c);
    t.runner.dispose();
    expect(t.counts.unregister).toBe(1);
    expect(t.runner.active()).toBe(0);
    t.runner.dispose();
    expect(t.counts.unregister).toBe(1);
    t.runner.play(clip(1000).c);
    expect(t.runner.active()).toBe(0);
    expect(t.counts.register).toBe(1);
  });

  it('registers the overlay once across plays and keeps it when clips run out', () => {
    const t = setup();
    t.runner.play(clip(100).c);
    t.advance(200);
    t.frame();
    t.runner.play(clip(100).c);
    t.runner.play(clip(100).c);
    t.advance(200);
    t.frame();
    expect(t.counts.register).toBe(1);
    expect(t.counts.unregister).toBe(0);
  });
});
