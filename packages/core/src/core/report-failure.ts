/** Reports a contained failure; reportError reaches window 'error' listeners so host monitoring sees it. */
export function reportFailure(error: unknown, label: string): void {
  if (typeof reportError === 'function') reportError(error);
  else console.error(`[fieldnotes] ${label}`, error);
}

/** Calls each listener of a snapshot of `listeners`; a throw goes to reportFailure(error, label). */
export function notifyEach(listeners: Iterable<() => void>, label: string): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch (error) {
      reportFailure(error, label);
    }
  }
}
