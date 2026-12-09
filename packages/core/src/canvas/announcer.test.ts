/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Announcer } from './announcer';

let region: HTMLDivElement;

beforeEach(() => {
  vi.useFakeTimers();
  region = document.createElement('div');
});

afterEach(() => {
  vi.useRealTimers();
});

describe('Announcer', () => {
  it('writes a message once the coalescing window ends', () => {
    const announcer = new Announcer(region);
    announcer.say('Note: A', 'selection');
    vi.advanceTimersByTime(149);
    expect(region.textContent).toBe('');
    vi.advanceTimersByTime(1);
    expect(region.textContent).toBe('Note: A');
  });

  it.each([
    [
      'a later selection replaces an earlier one',
      [
        ['Note: A', 'selection'],
        ['Note: B', 'selection'],
      ],
      'Note: B',
    ],
    [
      'a result drops the selection',
      [
        ['Note: A', 'selection'],
        ['Deleted 2 elements', 'result'],
      ],
      'Deleted 2 elements',
    ],
    [
      'a tool change and a selection are joined in order',
      [
        ['Select tool', 'tool'],
        ['Note: A', 'selection'],
      ],
      'Select tool. Note: A',
    ],
    [
      'host messages are all kept in order',
      [
        ['One', 'host'],
        ['Two', 'host'],
      ],
      'One. Two',
    ],
  ] as const)('coalesces one window: %s', (_name, messages, expected) => {
    const announcer = new Announcer(region);
    for (const [message, kind] of messages) announcer.say(message, kind);
    vi.advanceTimersByTime(150);
    expect(region.textContent).toBe(expected);
  });

  it('waits while busy and speaks once the gesture ends', () => {
    let busy = true;
    const announcer = new Announcer(region, () => busy);
    announcer.say('Note: A', 'selection');
    vi.advanceTimersByTime(150);
    expect(region.textContent).toBe('');
    busy = false;
    vi.advanceTimersByTime(149);
    expect(region.textContent).toBe('');
    vi.advanceTimersByTime(1);
    expect(region.textContent).toBe('Note: A');
  });

  it('changes the region text when the same message repeats', () => {
    const announcer = new Announcer(region);
    announcer.say('Saved', 'host');
    vi.advanceTimersByTime(150);
    const first = region.textContent;
    announcer.say('Saved', 'host');
    vi.advanceTimersByTime(150);
    const second = region.textContent;
    expect(second).not.toBe(first);
    expect(first?.trim()).toBe('Saved');
    expect(second?.trim()).toBe('Saved');
  });

  it('writes nothing after dispose or for a blank message', () => {
    const disposed = new Announcer(region);
    disposed.say('Note: A', 'selection');
    disposed.dispose();
    new Announcer(region).say('  ', 'host');
    vi.advanceTimersByTime(1000);
    expect(region.textContent).toBe('');
    expect(vi.getTimerCount()).toBe(0);
  });
});
