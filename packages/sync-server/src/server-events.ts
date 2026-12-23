interface Base {
  readonly at: number;
}

/** Operational event a host receives through `onEvent`; never carries element, presence or credential data. */
export type SyncServerEvent =
  | (Base & {
      type: 'connection-open';
      connectionId: string;
      room: string;
      userId?: string;
      role?: string;
    })
  | (Base & {
      type: 'connection-close';
      connectionId: string;
      room: string;
      userId?: string;
      role?: string;
      code: number;
      reason: string;
      durationMs: number;
    })
  | (Base & {
      type: 'rejected';
      stage: 'origin' | 'room' | 'cap' | 'auth' | 'capabilities' | 'expired';
      code: number;
      room?: string;
    })
  | (Base & {
      type: 'limit';
      kind:
        'message-rate' | 'byte-rate' | 'op-rate' | 'snapshot-rate' | 'message-size' | 'auth-queue';
      connectionId: string;
      room: string;
    })
  | (Base & { type: 'backpressure'; connectionId: string; room: string; bufferedBytes: number })
  | (Base & { type: 'quota'; connectionId: string; room: string; count: number })
  | (Base & { type: 'layer-quota'; connectionId: string; room: string; count: number })
  | (Base & { type: 'room-open'; room: string })
  | (Base & { type: 'room-idle-evicted'; room: string })
  | (Base & { type: 'error'; where: string; error: unknown });

type Unstamped<E> = E extends unknown ? Omit<E, 'at'> : never;

/** Sends one event, before `at` is stamped, to the host hook. */
export type EmitServerEvent = (event: Unstamped<SyncServerEvent>) => void;

/** Builds an emitter that stamps `at` and isolates the relay from a throwing hook. */
export function createEmitter(
  onEvent: ((event: SyncServerEvent) => void) | undefined,
  now: () => number = Date.now,
): EmitServerEvent {
  if (!onEvent) {
    return (event) => {
      if (event.type === 'error') console.error('[sync-server]', event.where, event.error);
    };
  }
  let reported = false;
  return (event) => {
    try {
      onEvent({ ...event, at: now() });
    } catch (err) {
      if (reported) return;
      reported = true;
      console.error('[sync-server] onEvent threw', err);
    }
  };
}

/** Live counts of a running sync server. */
export interface SyncServerStats {
  connections: number;
  pendingAuth: number;
  rooms: number;
  shuttingDown: boolean;
}
