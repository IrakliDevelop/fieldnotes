import { describe, expect, it, vi } from 'vitest';
import { Component, signal } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import type { BootstrapContext } from '@angular/platform-browser';
import { provideServerRendering, renderApplication } from '@angular/platform-server';
import * as ui from '@fieldnotes/ui';
import type { Viewport } from '@fieldnotes/core';
import { FIELDNOTES_VIEWPORT } from '@fieldnotes/angular';
import { Toolbar } from './index';

vi.mock('@fieldnotes/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof ui>()),
}));

@Component({
  selector: 'fn-test-root',
  imports: [Toolbar],
  providers: [{ provide: FIELDNOTES_VIEWPORT, useValue: signal<Viewport | null>(null) }],
  template: '<fn-toolbar />',
})
class Root {}

describe('@fieldnotes/angular/ui server rendering', () => {
  it('renders an empty fn-toolbar and creates no piece', async () => {
    const create = vi.spyOn(ui, 'createToolbar');
    const html = await renderApplication(
      (context: BootstrapContext) =>
        bootstrapApplication(Root, { providers: [provideServerRendering()] }, context),
      { document: '<fn-test-root></fn-test-root>', url: '/' },
    );
    expect(html).toMatch(/<fn-toolbar[^>]*><\/fn-toolbar>/);
    expect(create).not.toHaveBeenCalled();
  });
});
