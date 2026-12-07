import { describe, it, expect, vi, afterEach } from 'vitest';
import { createEmitter, type SyncServerEvent } from './server-events';

describe('createEmitter', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('stamps at with the injected clock', () => {
    const events: SyncServerEvent[] = [];
    const emit = createEmitter(
      (event) => events.push(event),
      () => 42,
    );

    emit({ type: 'room-open', room: 'R' });

    expect(events).toEqual([{ type: 'room-open', room: 'R', at: 42 }]);
  });

  it('never throws from a throwing hook and reports only the first throw', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failure = new Error('hook broke');
    const emit = createEmitter(() => {
      throw failure;
    });

    for (let i = 0; i < 3; i++) emit({ type: 'room-open', room: 'R' });

    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(consoleError.mock.calls[0]).toContain(failure);
  });

  it('logs error events and drops every other type without a hook', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failure = new Error('boom');
    const emit = createEmitter(undefined);

    emit({ type: 'room-open', room: 'R' });
    emit({ type: 'rejected', stage: 'origin', code: 403 });
    emit({ type: 'error', where: 'handleMessage', error: failure });

    expect(consoleError.mock.calls).toEqual([['[sync-server]', 'handleMessage', failure]]);
  });
});
