import {
  FIELDNOTES_MIME_TYPE,
  exportImage,
  exportPdf as exportPdfFn,
  exportSvg as exportSvgFn,
  isFrameElement,
  readSceneFile,
} from '@fieldnotes/core';
import type {
  ExportImageOptions,
  ExportPdfOptions,
  ExportSvgOptions,
  Viewport,
} from '@fieldnotes/core';
import type { FogManager } from '@fieldnotes/vtt';
import { attachPersistence } from './persistence';
import { connectRoom, leaveRoom, readRoom } from './room';
import type { Room, Scene, SceneId, SceneInstance } from './scene';
import { renderCollaborate } from './shell/collaborate';
import { addMenuItems } from './shell/menu';
import { openMermaidDialog } from './shell/mermaid-dialog';
import { createShell } from './shell/shell';
import type { Mounted } from './shell/shell';
import { embeds } from './scenes/embeds';
import { currentFog, fogClientPlugins, tabletop } from './scenes/tabletop';
import { whiteboard } from './scenes/whiteboard';
import { renderWidgetForExport } from './widgets';

declare global {
  interface Window {
    __playground: {
      sceneId: SceneId;
      viewport: Viewport;
      fog?: FogManager;
      laserSenders?: () => number;
      strokePreviews?: () => number;
    };
  }
}

const SCENES: readonly Scene[] = [whiteboard, tabletop, embeds];

// Test and demo hook: `?dir=rtl` lays the page out right to left before anything mounts.
if (new URLSearchParams(location.search).get('dir') === 'rtl') document.documentElement.dir = 'rtl';

const stage = document.getElementById('stage');
const chrome = document.getElementById('chrome');
if (!stage || !chrome) throw new Error('Missing #stage or #chrome');

let current: Mounted | null = null;
let room: Room | null = readRoom();
const shell = createShell(
  chrome,
  SCENES,
  () => current,
  (id) => {
    leave();
    mount(id);
  },
);

let firstMount = true;
// Test and demo hook: a scene with nothing saved starts empty instead of with its sample.
const blank = new URLSearchParams(location.search).has('blank');
const hasSavedDarkTheme = (): boolean =>
  localStorage.getItem('fieldnotes-playground-theme') === 'dark';

/** A mounted scene's persistence, room connection and menu items. */
interface Attached {
  /** Hands the live board to `room`: autosave stops, the board stays. */
  enter(room: Room): void;
  dispose(): void;
}
let attached: Attached | null = null;

const leave = (): void => {
  if (!room) return;
  leaveRoom(room);
  room = null;
};

// Leave room reloads the scene with its own saved board.
const leaveAndRemount = (): void => {
  leave();
  mount(current?.id ?? null);
};

const enterRoom = (next: Room): void => {
  if (!current) return;
  room = next;
  history.replaceState(null, '', `?scene=${current.id}&room=${next.id}`);
  attached?.enter(next);
  refreshCollaborate();
};

const topRight = chrome.querySelector<HTMLElement>('[data-chrome="top-right"]');
if (!topRight) throw new Error('Missing top-right zone');
const refreshCollaborate = renderCollaborate(topRight, {
  room: () => room,
  sceneId: () => current?.id ?? null,
  start: enterRoom,
  leave: leaveAndRemount,
  toast: shell.toast,
});
addMenuItems('room', [
  {
    id: 'leave-room',
    label: 'Leave room',
    icon: 'x',
    run: leaveAndRemount,
    hidden: () => room === null,
  },
]);

function download(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url));
}

/** Wires persistence, the room and the file/board menu to a mounted scene. */
function attach(instance: SceneInstance, sceneId: SceneId): Attached {
  const { viewport } = instance;
  if (hasSavedDarkTheme()) viewport.setTheme('dark');
  const selectedFrameId = (): string | undefined => {
    const [id] = viewport.getSelectedIds();
    if (!id || viewport.getSelectedIds().length !== 1) return undefined;
    const element = viewport.store.getById(id);
    return element && isFrameElement(element) && element.parentId === undefined ? id : undefined;
  };
  const disposed = new AbortController();
  // An abort also stops the pending persistence load from republishing a destroyed viewport.
  try {
    let detach: (() => void) | null = null;
    let connection: { dispose(): void } | null = null;
    const join = (joined: Room): void => {
      connection = connectRoom(viewport, sceneId, joined, {
        plugins: fogClientPlugins(),
        onPeers: shell.setPeers,
      });
    };
    // Published once the board is loaded so tests never race the initial restore.
    const publish = (): void => {
      const fog = sceneId === 'tabletop' ? currentFog() : null;
      // A room joined before the load finished already installed its presence hooks.
      const { laserSenders, strokePreviews } = window.__playground ?? {};
      window.__playground = {
        sceneId,
        viewport,
        ...(fog && { fog }),
        ...(laserSenders && { laserSenders }),
        ...(strokePreviews && { strokePreviews }),
      };
    };
    const joining = room;
    if (joining?.role === 'guest') {
      // A guest starts empty; the room's snapshot fills the board.
      publish();
      join(joining);
    } else {
      void attachPersistence(viewport, sceneId, {
        onFirstVisit: () => {
          if (!blank) instance.loadSample();
        },
        toast: shell.toast,
        // In a room the board belongs to the room; the saved board stays as it was.
        autosave: joining === null,
        signal: disposed.signal,
      }).then((dispose) => {
        if (disposed.signal.aborted) {
          dispose();
          return;
        }
        // Collaborate clicked before the load finished: the room already owns the board.
        if (connection) dispose();
        else detach = dispose;
        publish();
        if (joining) join(joining);
      });
    }

    // iOS Safari only delivers change events to a file input that is in the document.
    const input = document.createElement('input');
    input.type = 'file';
    input.accept =
      '.fieldnotes,.json,.png,.svg,application/vnd.fieldnotes+json,application/json,image/png,image/svg+xml';
    input.hidden = true;
    document.body.append(input);
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      input.value = '';
      if (!file) return;
      const state = await readSceneFile(file, viewport.elementRegistry);
      if (!state) {
        shell.toast(
          'No board in that file. Open a .fieldnotes or JSON file, or an export with board data.',
        );
        return;
      }
      try {
        viewport.loadState(state);
      } catch {
        shell.toast("Couldn't open that file");
      }
    });

    const pngOptions = (): ExportImageOptions => {
      const frameId = selectedFrameId();
      return frameId
        ? { frameId, scale: 2, renderHtml: renderWidgetForExport }
        : { scale: 2, padding: 32, renderHtml: renderWidgetForExport };
    };
    const svgOptions = (): ExportSvgOptions => {
      const frameId = selectedFrameId();
      return frameId
        ? { frameId, renderHtml: renderWidgetForExport }
        : { padding: 32, renderHtml: renderWidgetForExport };
    };
    const pdfOptions = (): ExportPdfOptions => {
      const selected = selectedFrameId();
      if (selected) return { frameIds: [selected], renderHtml: renderWidgetForExport };
      const rootIds = viewport.store
        .getAll()
        .filter(
          (el) =>
            isFrameElement(el) &&
            el.parentId === undefined &&
            viewport.layerManager.isLayerVisible(el.layerId),
        )
        .map((el) => el.id);
      if (rootIds.length > 0) return { frameIds: rootIds, renderHtml: renderWidgetForExport };
      return { padding: 32, renderHtml: renderWidgetForExport };
    };
    const exportPng = (options: ExportImageOptions): Promise<void> =>
      exportImage(viewport, options)
        .then((blob) => {
          if (blob) download(`fieldnotes-${sceneId}.png`, blob);
          else shell.toast('Nothing to export');
        })
        .catch(() => shell.toast('Export failed'));
    const exportSvg = (options: ExportSvgOptions): Promise<void> =>
      exportSvgFn(viewport, options)
        .then((svg) =>
          download(`fieldnotes-${sceneId}.svg`, new Blob([svg], { type: 'image/svg+xml' })),
        )
        .catch(() => shell.toast('Export failed'));
    const exportPdf = (): Promise<void> =>
      exportPdfFn(viewport, pdfOptions())
        .then((blob) => {
          if (blob) download(`fieldnotes-${sceneId}.pdf`, blob);
          else shell.toast('Nothing to export');
        })
        .catch(() => shell.toast('Export failed'));

    const removers = [
      addMenuItems('file', [
        {
          id: 'open-board',
          label: 'Open board file',
          icon: 'upload',
          run: () => input.click(),
          // Replacing layers wholesale emits no per-layer events, so peers would never see it.
          hidden: () => room !== null,
        },
        {
          id: 'import-mermaid',
          label: 'Import Mermaid',
          icon: 'insert',
          // Element adds are synced, so guests in a room can import too.
          run: () =>
            openMermaidDialog(
              viewport,
              shell.toast,
              document.querySelector<HTMLElement>('#chrome button[aria-label="Menu"]'),
            ),
        },
        {
          id: 'save-board',
          label: 'Save board',
          icon: 'download',
          run: () =>
            download(
              `fieldnotes-${sceneId}.fieldnotes`,
              new Blob([viewport.exportJSON()], { type: FIELDNOTES_MIME_TYPE }),
            ),
        },
        {
          id: 'export-png',
          label: 'Export PNG',
          icon: 'image',
          run: () => exportPng(pngOptions()),
        },
        {
          id: 'export-svg',
          label: 'Export SVG',
          icon: 'file',
          run: () => exportSvg(svgOptions()),
        },
        {
          id: 'export-pdf',
          label: 'Export PDF',
          icon: 'file',
          run: exportPdf,
        },
        {
          id: 'export-png-scene',
          label: 'Export PNG with board data',
          icon: 'image',
          run: () => exportPng({ ...pngOptions(), embedScene: true }),
        },
        {
          id: 'export-svg-scene',
          label: 'Export SVG with board data',
          icon: 'file',
          run: () => exportSvg({ ...svgOptions(), embedScene: true }),
        },
      ]),
      addMenuItems('board', [
        {
          id: 'dark-board',
          label: 'Dark board',
          icon: 'moon',
          run: () => {
            viewport.setTheme('dark');
            localStorage.setItem('fieldnotes-playground-theme', 'dark');
            shell.refresh();
          },
          hidden: () => viewport.getTheme().base === 'dark',
        },
        {
          id: 'light-board',
          label: 'Light board',
          icon: 'sun',
          run: () => {
            viewport.setTheme({ base: 'light', tokens: { pattern: '#d4d4d8' } });
            localStorage.removeItem('fieldnotes-playground-theme');
            shell.refresh();
          },
          hidden: () => viewport.getTheme().base === 'light',
        },
        {
          id: 'load-sample',
          label: 'Load sample',
          icon: 'template',
          run: () => instance.loadSample(),
        },
        {
          id: 'reset-board',
          label: 'Reset board',
          icon: 'refresh',
          run: () => instance.loadSample(),
        },
      ]),
    ];
    return {
      enter: (next) => {
        detach?.();
        detach = null;
        join(next);
      },
      dispose: () => {
        disposed.abort();
        detach?.();
        connection?.dispose();
        input.remove();
        for (const remove of removers) remove();
      },
    };
  } catch (error) {
    disposed.abort();
    throw error;
  }
}

const mount = (id: string | null): void => {
  const scene = SCENES.find((s) => s.id === id) ?? whiteboard;
  const isFirst = firstMount;
  firstMount = false;
  attached?.dispose();
  attached = null;
  current?.instance?.dispose();
  stage.replaceChildren();
  try {
    const instance = scene.mount({ stage, shell, room });
    current = { id: scene.id, instance };
    try {
      attached = attach(instance, scene.id);
    } catch (error) {
      instance.dispose();
      throw error;
    }
    history.replaceState(
      null,
      '',
      room
        ? `?scene=${scene.id}&room=${room.id}${room.role === 'guest' ? '&guest' : ''}`
        : `?scene=${scene.id}${blank ? '&blank' : ''}`,
    );
  } catch {
    stage.replaceChildren();
    current = { id: scene.id, instance: null };
    Reflect.deleteProperty(window, '__playground');
    shell.toast("Couldn't open that scene");
    if (isFirst && scene !== whiteboard) {
      mount(whiteboard.id);
      return;
    }
  }
  shell.refresh();
  refreshCollaborate();
};

mount(new URLSearchParams(location.search).get('scene'));
