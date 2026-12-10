import { afterEach, describe, expect, it, vi } from 'vitest';
import { notifyEach, reportFailure } from './report-failure';

describe('reportFailure', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('routes the error through reportError when it exists', () => {
    const reportSpy = vi.fn();
    vi.stubGlobal('reportError', reportSpy);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const error = new Error('boom');

    reportFailure(error, 'render failed');

    expect(reportSpy).toHaveBeenCalledWith(error);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('falls back to a labelled console.error when reportError is unavailable', () => {
    vi.stubGlobal('reportError', undefined);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const error = new Error('boom');

    reportFailure(error, 'render failed');

    expect(errorSpy).toHaveBeenCalledWith('[fieldnotes] render failed', error);
  });
});

describe('notifyEach', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reports a throwing listener and still calls the next one', () => {
    const reportSpy = vi.fn();
    vi.stubGlobal('reportError', reportSpy);
    const error = new Error('boom');
    const calls: string[] = [];
    const listeners = new Set<() => void>([
      () => {
        throw error;
      },
      () => calls.push('second'),
    ]);

    notifyEach(listeners, 'listener failed');

    expect(reportSpy).toHaveBeenCalledWith(error);
    expect(calls).toEqual(['second']);
  });

  it('does not call a listener added during the notification', () => {
    const calls: string[] = [];
    const listeners = new Set<() => void>();
    listeners.add(() => {
      calls.push('first');
      listeners.add(() => calls.push('added'));
    });

    notifyEach(listeners, 'listener failed');

    expect(calls).toEqual(['first']);
  });
});
