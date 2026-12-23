import { describe, it, expect } from 'vitest';
import {
  AddElementCommand,
  RemoveElementCommand,
  UpdateElementCommand,
  UpdateElementsCommand,
  BatchCommand,
} from './commands';
import { ElementStore } from '../elements/element-store';
import { createNote, createStroke } from '../elements/element-factory';
import { createFrame } from '../elements/frame-element';

describe('AddElementCommand', () => {
  it('adds element on execute', () => {
    const store = new ElementStore();
    const note = createNote({ position: { x: 0, y: 0 } });
    const cmd = new AddElementCommand(note);

    cmd.execute(store);

    expect(store.count).toBe(1);
    expect(store.getById(note.id)).toBeDefined();
  });

  it('removes element on undo', () => {
    const store = new ElementStore();
    const note = createNote({ position: { x: 0, y: 0 } });
    const cmd = new AddElementCommand(note);

    cmd.execute(store);
    cmd.undo(store);

    expect(store.count).toBe(0);
  });
});

describe('RemoveElementCommand', () => {
  it('removes element on execute', () => {
    const store = new ElementStore();
    const note = createNote({ position: { x: 0, y: 0 } });
    store.add(note);
    const cmd = new RemoveElementCommand(note);

    cmd.execute(store);

    expect(store.count).toBe(0);
  });

  it('restores element on undo', () => {
    const store = new ElementStore();
    const note = createNote({ position: { x: 0, y: 0 } });
    store.add(note);
    const cmd = new RemoveElementCommand(note);

    cmd.execute(store);
    cmd.undo(store);

    expect(store.count).toBe(1);
    expect(store.getById(note.id)).toBeDefined();
  });
});

describe('restoring an element whose parent is gone', () => {
  it('RemoveElementCommand.undo drops parentId when the parent is on another layer', () => {
    const store = new ElementStore();
    const frame = createFrame({ position: { x: 0, y: 0 }, size: { w: 120, h: 90 }, layerId: 'a' });
    const note = createNote({ position: { x: 10, y: 10 }, layerId: 'a', parentId: frame.id });
    store.add(frame);
    store.add(note);
    const cmd = new RemoveElementCommand(note);
    cmd.execute(store);
    store.update(frame.id, { layerId: 'b' }, { origin: 'remote' });

    cmd.undo(store);

    expect(store.getById(note.id)).not.toHaveProperty('parentId');
  });

  it('AddElementCommand.execute keeps parentId when the parent is present on the same layer', () => {
    const store = new ElementStore();
    const frame = createFrame({ position: { x: 0, y: 0 }, size: { w: 120, h: 90 }, layerId: 'a' });
    const note = createNote({ position: { x: 10, y: 10 }, layerId: 'a', parentId: frame.id });
    store.add(frame);

    new AddElementCommand(note).execute(store);

    expect(store.getById(note.id)?.parentId).toBe(frame.id);
  });

  it('AddElementCommand.execute drops parentId when the parent was deleted', () => {
    const store = new ElementStore();
    const note = createNote({ position: { x: 10, y: 10 }, parentId: 'gone' });

    new AddElementCommand(note).execute(store);

    expect(store.getById(note.id)).not.toHaveProperty('parentId');
  });
});

describe('UpdateElementCommand', () => {
  it('applies new state on execute', () => {
    const store = new ElementStore();
    const note = createNote({ position: { x: 0, y: 0 } });
    store.add(note);
    const updated = { ...note, position: { x: 50, y: 50 } };
    const cmd = new UpdateElementCommand(note.id, note, updated);

    cmd.execute(store);

    expect(store.getById(note.id)?.position).toEqual({ x: 50, y: 50 });
  });

  it('restores previous state on undo', () => {
    const store = new ElementStore();
    const note = createNote({ position: { x: 0, y: 0 } });
    store.add(note);
    const updated = { ...note, position: { x: 50, y: 50 } };
    const cmd = new UpdateElementCommand(note.id, note, updated);

    cmd.execute(store);
    cmd.undo(store);

    expect(store.getById(note.id)?.position).toEqual({ x: 0, y: 0 });
  });

  it('replays as a local update with newer versions and no editor', () => {
    const store = new ElementStore();
    const note = { ...createNote({ position: { x: 0, y: 0 } }), version: 4, editor: 'A' };
    const updated = { ...note, position: { x: 50, y: 50 }, version: 9, editor: 'B' };
    store.add(note);
    const command = new UpdateElementCommand(note.id, note, updated);

    const origins: (string | undefined)[] = [];
    store.on('update', (_change, meta) => origins.push(meta.origin));

    command.execute(store);
    expect(store.getById(note.id)).toMatchObject({ position: { x: 50, y: 50 }, version: 5 });
    expect(store.getById(note.id)).not.toHaveProperty('editor');

    command.undo(store);
    expect(store.getById(note.id)).toMatchObject({ position: { x: 0, y: 0 }, version: 6 });
    expect(store.getById(note.id)).not.toHaveProperty('editor');
    expect(origins).toEqual([undefined, undefined]);
  });

  it('undo clears a key that the update newly added', () => {
    const store = new ElementStore();
    const note = createNote({ position: { x: 0, y: 0 } });
    store.add(note);
    const updated = { ...note, groupId: 'g1' };
    const cmd = new UpdateElementCommand(note.id, note, updated);

    cmd.execute(store);
    expect(store.getById(note.id)?.groupId).toBe('g1');

    cmd.undo(store);
    expect(store.getById(note.id)?.groupId).toBeUndefined();
  });

  it('undo leaves keys the step did not change as another writer set them', () => {
    const store = new ElementStore();
    const note = createNote({ position: { x: 0, y: 0 } });
    store.add(note);
    const cmd = new UpdateElementCommand(note.id, note, { ...note, position: { x: 9, y: 9 } });
    cmd.execute(store);
    store.update(note.id, { backgroundColor: '#123456' }, { origin: 'remote' });

    cmd.undo(store);

    expect(store.getById(note.id)).toMatchObject({
      position: { x: 0, y: 0 },
      backgroundColor: '#123456',
    });
  });
});

describe('UpdateElementsCommand', () => {
  it('replays a parent and child layer move atomically in input order', () => {
    const store = new ElementStore();
    const parent = { ...createNote({ position: { x: 0, y: 0 }, layerId: 'a' }), id: 'parent' };
    const child = {
      ...createNote({ position: { x: 10, y: 0 }, layerId: 'a', parentId: 'parent' }),
      id: 'child',
    };
    store.add(parent);
    store.add(child);
    const command = new UpdateElementsCommand([
      { previous: parent, current: { ...parent, layerId: 'b', groupId: 'g1' } },
      { previous: child, current: { ...child, layerId: 'b' } },
    ]);
    const events: string[] = [];
    store.on('update', ({ current }) => events.push(current.id));

    command.execute(store);
    expect(events).toEqual(['parent', 'child']);
    expect(store.getById('child')).toMatchObject({ layerId: 'b', parentId: 'parent' });

    command.undo(store);
    expect(events).toEqual(['parent', 'child', 'parent', 'child']);
    expect(store.getById('parent')?.groupId).toBeUndefined();
    expect(store.getById('child')).toMatchObject({ layerId: 'a', parentId: 'parent' });
  });
});

describe('BatchCommand', () => {
  it('changes nothing and emits nothing when a later command cannot apply', () => {
    const store = new ElementStore();
    const first = createNote({ position: { x: 0, y: 0 } });
    const second = createNote({ position: { x: 100, y: 0 } });
    store.add(first);
    store.add(second);
    store.add(createNote({ position: { x: 100, y: 0 }, parentId: second.id }), {
      origin: 'remote',
    });
    const batch = new BatchCommand([
      new RemoveElementCommand(first),
      new RemoveElementCommand(second),
    ]);
    const events: string[] = [];
    store.on('remove', ({ id }) => events.push(id));

    expect(() => batch.execute(store)).toThrow('Invalid hierarchy');

    expect(store.getById(first.id)).toBeDefined();
    expect(events).toEqual([]);
  });

  it('runs commands that are not element commands only for real', () => {
    const store = new ElementStore();
    let runs = 0;
    const batch = new BatchCommand([{ execute: () => (runs += 1), undo: () => undefined }]);

    batch.execute(store);

    expect(runs).toBe(1);
  });

  it('executes all commands in order', () => {
    const store = new ElementStore();
    const n1 = createNote({ position: { x: 0, y: 0 } });
    const n2 = createNote({ position: { x: 100, y: 100 } });
    const batch = new BatchCommand([new AddElementCommand(n1), new AddElementCommand(n2)]);

    batch.execute(store);

    expect(store.count).toBe(2);
  });

  it('undoes all commands in reverse order', () => {
    const store = new ElementStore();
    const n1 = createNote({ position: { x: 0, y: 0 } });
    const n2 = createNote({ position: { x: 100, y: 100 } });
    const batch = new BatchCommand([new AddElementCommand(n1), new AddElementCommand(n2)]);

    batch.execute(store);
    batch.undo(store);

    expect(store.count).toBe(0);
  });

  it('handles mixed add and remove commands', () => {
    const store = new ElementStore();
    const existing = createNote({ position: { x: 0, y: 0 } });
    store.add(existing);
    const newEl = createStroke({ points: [{ x: 0, y: 0, pressure: 0.5 }] });
    const batch = new BatchCommand([
      new RemoveElementCommand(existing),
      new AddElementCommand(newEl),
    ]);

    batch.execute(store);
    expect(store.count).toBe(1);
    expect(store.getById(newEl.id)).toBeDefined();

    batch.undo(store);
    expect(store.count).toBe(1);
    expect(store.getById(existing.id)).toBeDefined();
  });

  it('restores a frame before restoring detached child links', () => {
    const store = new ElementStore();
    const parent = {
      ...createFrame({ position: { x: 0, y: 0 }, size: { w: 120, h: 90 }, index: 'a0' }),
      id: 'parent',
    };
    const first = {
      ...createNote({ position: { x: 10, y: 30 }, parentId: parent.id, index: 'a1' }),
      id: 'first',
    };
    const second = {
      ...createNote({ position: { x: 20, y: 40 }, parentId: parent.id, index: 'a2' }),
      id: 'second',
    };
    store.add(parent);
    store.add(first);
    store.add(second);

    const detach = new UpdateElementsCommand([
      { previous: first, current: { ...first, parentId: undefined } },
      { previous: second, current: { ...second, parentId: undefined } },
    ]);
    const batch = new BatchCommand([detach, new RemoveElementCommand(parent)]);

    batch.execute(store);
    expect(store.getById(parent.id)).toBeUndefined();
    expect(store.getById(first.id)?.parentId).toBeUndefined();
    expect(store.getById(second.id)?.parentId).toBeUndefined();

    batch.undo(store);
    expect(store.getById(parent.id)).toBeDefined();
    expect(store.getById(first.id)?.parentId).toBe(parent.id);
    expect(store.getById(second.id)?.parentId).toBe(parent.id);
  });
});
