import {
  Viewport,
  VERSION,
  HandTool,
  PencilTool,
  EraserTool,
  SelectTool,
  ArrowTool,
  NoteTool,
  TextTool,
  ShapeTool,
  FrameTool,
  LaserTool,
  RemoteLaserOverlay,
  PingTool,
  PingInput,
  RemotePingOverlay,
  toPingPresence,
  CameraAnimator,
  RemoteFocusReceiver,
  toFocusPresence,
  captureCameraView,
  AutoSave,
  IndexedDBAdapter,
  createStroke,
  createNote,
  PeerRoster,
  RemoteCursorOverlay,
  createPresentationSource,
  defaultFeatures,
  minimapFeature,
  setTextFontFamily,
  exportImage,
  exportSvg,
  exportPdf,
} from '@fieldnotes/core';
import type {
  AlignEdge,
  DistributeAxis,
  CameraView,
  FocusAudience,
  ShapeKind,
} from '@fieldnotes/core';
import {
  MeasureTool,
  RemoteMeasureOverlay,
  toMeasurePresence,
  PathTool,
  RemotePathOverlay,
  toPathPresence,
  registerVttElementTypes,
  createFogPlugin,
  FogTool,
  TemplateTool,
  GridController,
  createGrid,
  gridElementTypeDefinition,
  MovementTracker,
  RemoteMovementOverlay,
  toMovementPresence,
  DEFAULT_MOVEMENT_BANDS_COLORS,
} from '@fieldnotes/vtt';
import { createFogClientPlugin } from '@fieldnotes/vtt/sync';
import type {
  FogOperation,
  MeasurePresence,
  PathPresence,
  PathEmission,
  MovementKind,
  MovementTrackOptions,
} from '@fieldnotes/vtt';
import { createSampleBoard } from './sample-board';
import { parseBenchCount } from './bench';
import { connectTeleportEffect } from './animations/effects';

// Register VTT element types (grid, template) before creating the viewport
registerVttElementTypes();
import { SyncClient, BroadcastChannelTransport } from '@fieldnotes/sync';

console.log(`Field Notes v${VERSION}`);

const container = document.getElementById('canvas');
if (!container) throw new Error('Missing #canvas element');

const requestedTheme = new URLSearchParams(location.search).get('theme');
const queryTheme =
  requestedTheme === 'light' || requestedTheme === 'dark' || requestedTheme === 'system'
    ? requestedTheme
    : undefined;

const fogPlugin = createFogPlugin({
  editorStyle: {
    kind: 'procedural',
    backdrop: 'rgba(30, 40, 60, 0.45)',
    tint: 'rgba(150, 170, 210, 0.8)',
    opacity: 0.45,
    scale: 256,
    seed: 42,
    detail: 2,
  },
  playerStyle: {
    kind: 'procedural',
    backdrop: '#0b1020',
    tint: '#596683',
    opacity: 0.55,
    scale: 256,
    seed: 42,
    detail: 2,
  },
});

const viewport = new Viewport(container, {
  background: { pattern: 'dots', spacing: 24 },
  theme: queryTheme ?? { base: 'light', tokens: { pattern: '#c0c0c0' } },
  plugins: [fogPlugin, ...defaultFeatures(), minimapFeature()],
  onImageError: ({ src }) => {
    console.warn('Image failed to load:', src);
    showToast('image-error-toast', 'Image failed to load');
  },
});

const gridController = new GridController({
  store: viewport.store,
  recorder: viewport.historyRecorder,
  requestRender: () => viewport.requestRender(),
  getActiveLayerId: () => viewport.layerManager.activeLayerId,
  toolContext: viewport.toolContext,
  defaultGridSize: 24,
  elementRegistry: viewport.elementRegistry,
  constraintService: viewport.constraintProxy,
});

const searchParams = new URLSearchParams(location.search);
const sampleParam = searchParams.has('sample');
const benchCount = parseBenchCount(searchParams);

const hand = new HandTool();
const pencil = new PencilTool({ color: '#1a1a1a', width: 2 });
const highlighter = new PencilTool({
  name: 'highlighter',
  width: 12,
  opacity: 0.4,
  blendMode: 'multiply',
  color: '#ffeb3b',
});
const eraser = new EraserTool();
const select = new SelectTool();
const arrow = new ArrowTool({ color: '#1a1a1a', width: 2 });
const note = new NoteTool();
const text = new TextTool();
const shape = new ShapeTool({ strokeColor: '#1a1a1a' });
const frame = new FrameTool();
const measure = new MeasureTool();
// Movement measuring: 30 ft of a typical walk in green, the dash out to 60 ft
// in amber, anything past that in the tool's own red.
const path = new PathTool({
  rangeBands: [
    { feet: 30, color: '#2E7D32' },
    { feet: 60, color: '#F9A825' },
  ],
  color: '#C62828',
});
const template = new TemplateTool();
const laser = new LaserTool();
const ping = new PingTool();

viewport.toolManager.register(hand);
viewport.toolManager.register(pencil);
viewport.toolManager.register(highlighter);
viewport.toolManager.register(eraser);
viewport.toolManager.register(select);
viewport.toolManager.register(arrow);
viewport.toolManager.register(note);
viewport.toolManager.register(text);
viewport.toolManager.register(shape);
viewport.toolManager.register(frame);
viewport.toolManager.register(measure);
viewport.toolManager.register(path);
viewport.toolManager.register(template);
viewport.toolManager.register(laser);
viewport.toolManager.register(ping);

// Rich-marker canvas painter + activation (Task A11 e2e coverage). Declared up
// front — before any state loads — so a 'demo-marker' html element never
// DOM-flashes while the painter registers. The painter draws a solid disc in
// the spec's marker color plus a small label offset toward the bottom edge,
// so a pixel probe at the element's centre reads pure #1E88E5 rather than the
// label's white glyph.
const MARKER_COLOR = '#1E88E5';
viewport.expectCanvasHtmlTypes(['demo-marker']);
const markerPainterCalls = { count: 0 };
(window as unknown as Record<string, unknown>).__fieldnotes_marker_painter_calls =
  markerPainterCalls;
viewport.registerHtmlPainter('demo-marker', ({ ctx, size }) => {
  markerPainterCalls.count += 1;
  const cx = size.w / 2;
  const cy = size.h / 2;
  const radius = Math.max(1, Math.min(size.w, size.h) / 2 - 2);
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fillStyle = MARKER_COLOR;
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = '10px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText('M', cx, size.h - 4);
});

// `?activation=single` selects a one-tap surface (case 3 / touch parity);
// otherwise the demo defaults to the 'double' gesture surface.
const activationMode: 'single' | 'double' =
  new URLSearchParams(location.search).get('activation') === 'single' ? 'single' : 'double';
viewport.setActivation({ gesture: activationMode });
const markerActivations: unknown[] = [];
(window as unknown as Record<string, unknown>).__fieldnotes_marker_activations = markerActivations;
viewport.onElementActivate((event) => {
  markerActivations.push(event);
});

let autoSaveToastShown = false;

function showToast(id: string, message: string): void {
  if (document.getElementById(id)) return;
  const toast = document.createElement('div');
  toast.id = id;
  toast.className = 'demo-toast';
  const text = document.createElement('span');
  text.textContent = message;
  const close = document.createElement('button');
  close.textContent = '✕';
  close.addEventListener('click', () => toast.remove());
  toast.append(text, close);
  (document.getElementById('toast-container') ?? document.body).appendChild(toast);
}

// Tabs share one autosave key, so the last tab to save wins.
const autoSave = new AutoSave(viewport.store, viewport.camera, {
  layerManager: viewport.layerManager,
  pluginStateManager: viewport.plugins,
  // Saves on plugin state changes too, such as the fog.
  changeEmitters: [{ onChange: (listener) => viewport.onStateChange(listener) }],
  adapter: new IndexedDBAdapter(),
  onError: (error) => {
    console.error('Auto-save failed', error);
    // toast shows once per page load; AutoSave has no success callback to reset on
    if (autoSaveToastShown) return;
    autoSaveToastShown = true;
    showToast('autosave-toast', 'Auto-save failed — storage may be full');
  },
});
if (!benchCount) {
  void (async () => {
    if (sampleParam) {
      // runs after the await: loadSampleBoard reads grid-panel consts declared further down
      await Promise.resolve();
      loadSampleBoard();
      return;
    }
    const savedState = await autoSave.load();
    if (savedState) {
      for (const el of savedState.elements) {
        if (el.type === 'html' && 'domId' in el && typeof el.domId === 'string') {
          if (!document.getElementById(el.domId)) {
            document.body.appendChild(createDemoWidget(el.domId));
          }
        }
      }
      viewport.loadState(savedState);
      console.log('Restored auto-saved state');
    }
    autoSave.start();
  })();
}

const emptyHint = document.getElementById('empty-hint');

function updateEmptyHint(): void {
  if (!emptyHint) return;
  emptyHint.style.display = viewport.store.getAll().length === 0 ? '' : 'none';
}

viewport.store.on('add', updateEmptyHint);
viewport.store.on('remove', updateEmptyHint);
updateEmptyHint();

viewport.setTool('select');

function syncToolButtons(name: string) {
  document.querySelectorAll<HTMLButtonElement>('#toolbar button').forEach((btn) => {
    const tool = btn.dataset['tool'];
    if (!tool) return;
    const isActive = tool === name;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-pressed', String(isActive));
  });
}

function setActiveTool(name: string) {
  viewport.setTool(name);
  syncToolButtons(name);
}

viewport.toolManager.onChange((name) => {
  syncToolButtons(name);
});

document.getElementById('toolbar')?.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest('button');
  const toolName = btn?.dataset['tool'];
  if (toolName) setActiveTool(toolName);
});

document
  .getElementById('present-btn')
  ?.addEventListener('click', () => viewport.runAction('presentation.start'));
document
  .getElementById('palette-btn')
  ?.addEventListener('click', () => viewport.runAction('palette.open'));
document
  .getElementById('help-btn')
  ?.addEventListener('click', () => viewport.runAction('palette.help'));
const themeButton = document.getElementById('theme-btn');
themeButton?.addEventListener('click', () => {
  viewport.setTheme(
    viewport.getTheme().base === 'dark'
      ? { base: 'light', tokens: { pattern: '#c0c0c0' } }
      : 'dark',
  );
});
viewport.onThemeChange((theme) => {
  if (!themeButton) return;
  const isDark = theme.base === 'dark';
  themeButton.setAttribute('aria-pressed', String(isDark));
});
const initialTheme = viewport.getTheme();
if (themeButton) {
  const isDark = initialTheme.base === 'dark';
  themeButton.setAttribute('aria-pressed', String(isDark));
}

const presentationBar = document.getElementById('presentation-bar');
const presentationCounter = presentationBar?.querySelector('[data-presentation="counter"]');

presentationBar?.addEventListener('click', (e) => {
  const action = (e.target as HTMLElement).closest<HTMLButtonElement>('button')?.dataset[
    'presentation'
  ];
  if (action === 'laser') setActiveTool('laser');
  else if (action === 'previous' || action === 'next' || action === 'exit') {
    viewport.runAction(`presentation.${action}`);
  }
  viewport.domLayer.parentElement?.focus({ preventScroll: true });
});

const presentationSource = createPresentationSource(viewport);
function renderPresentationBar() {
  const state = presentationSource.getSnapshot();
  if (presentationBar) presentationBar.hidden = !state.active;
  if (presentationCounter)
    presentationCounter.textContent = state.active ? `${state.index + 1} / ${state.count}` : '';
}
presentationSource.subscribe(renderPresentationBar);
renderPresentationBar();

const fileInput = document.getElementById('image-file') as HTMLInputElement | null;

fileInput?.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const src = reader.result;
    if (typeof src !== 'string') return;
    const rect = container.getBoundingClientRect();
    const center = viewport.camera.screenToWorld({
      x: rect.width / 2,
      y: rect.height / 2,
    });
    viewport.addImage(src, { x: center.x - 150, y: center.y - 100 });
  };
  reader.readAsDataURL(file);
  fileInput.value = '';
});

document.getElementById('image-btn')?.addEventListener('click', () => {
  fileInput?.click();
});

let widgetCounter = 0;

function createDemoWidget(id: string): HTMLElement {
  const widget = document.createElement('div');
  widget.id = id;
  Object.assign(widget.style, {
    padding: '12px',
    background: 'white',
    borderRadius: '8px',
    boxShadow: '0 2px 12px rgba(0,0,0,0.15)',
    fontFamily: 'system-ui, sans-serif',
    fontSize: '14px',
  });
  const title = document.createElement('strong');
  title.textContent = 'HTML Widget';

  const desc = document.createElement('p');
  Object.assign(desc.style, { margin: '8px 0 4px', color: '#666' });
  desc.textContent = 'This is an embedded DOM element.';

  const btn = document.createElement('button');
  Object.assign(btn.style, {
    padding: '4px 12px',
    borderRadius: '4px',
    border: '1px solid #ddd',
    cursor: 'pointer',
  });
  btn.textContent = 'Click me';
  btn.addEventListener('click', () => {
    btn.textContent = 'Clicked!';
    console.log('HTML widget button clicked!');
  });

  widget.appendChild(title);
  widget.appendChild(desc);
  widget.appendChild(btn);
  return widget;
}

document.getElementById('embed-btn')?.addEventListener('click', () => {
  const id = `demo-widget-${widgetCounter++}`;
  const widget = createDemoWidget(id);
  const rect = container.getBoundingClientRect();
  const center = viewport.camera.screenToWorld({
    x: rect.width / 2,
    y: rect.height / 2,
  });
  viewport.addHtmlElement(widget, { x: center.x - 100, y: center.y - 75 });
});

document.getElementById('insert-shape-btn')?.addEventListener('click', () => {
  viewport.addShape();
  setActiveTool('select');
});

const brushSlider = document.getElementById('brush-size') as HTMLInputElement | null;
const brushPreview = document.getElementById('brush-preview');
const brushLabel = document.getElementById('brush-label');

brushSlider?.addEventListener('input', () => {
  const width = Number(brushSlider.value);
  if (brushPreview) {
    const size = Math.max(4, width + 4);
    brushPreview.style.width = `${size}px`;
    brushPreview.style.height = `${size}px`;
  }
  if (brushLabel) brushLabel.textContent = `${width}px`;
  if (viewport.getSelectionStyle() !== null) {
    viewport.applyStyleToSelection({ strokeWidth: width });
  } else {
    pencil.setOptions({ width });
    arrow.setOptions({ width });
    shape.setOptions({ strokeWidth: width });
  }
});

const notePanel = document.getElementById('note-panel');
const noteBgInput = document.getElementById('note-bg') as HTMLInputElement | null;
const noteTextColorInput = document.getElementById('note-text-color') as HTMLInputElement | null;
const noteFontSizeSelect = document.getElementById('note-font-size') as HTMLSelectElement | null;

function getSelectedNoteElement() {
  const ids = select.selectedIds;
  if (ids.length !== 1) return null;
  const el = viewport.store.getAll().find((e) => e.id === ids[0]);
  if (el && el.type === 'note') return el;
  return null;
}

function updateNotePanel() {
  const activeTool = viewport.toolManager.activeTool?.name;
  const selectedNote = getSelectedNoteElement();
  const show = activeTool === 'note' || selectedNote !== null;
  if (notePanel) notePanel.style.display = show ? 'flex' : 'none';

  if (selectedNote && noteBgInput) {
    noteBgInput.value = selectedNote.backgroundColor;
  }
  if (selectedNote && noteTextColorInput) {
    noteTextColorInput.value = selectedNote.textColor;
  }
  if (selectedNote && noteFontSizeSelect) {
    noteFontSizeSelect.value = String(selectedNote.fontSize ?? 14);
  }
}

viewport.toolManager.onChange(updateNotePanel);
viewport.store.on('update', updateNotePanel);

noteBgInput?.addEventListener('input', () => {
  const color = noteBgInput.value;
  note.setOptions({ backgroundColor: color });
  if (viewport.getSelectionStyle() !== null) {
    viewport.applyStyleToSelection({ fillColor: color });
  }
});

noteTextColorInput?.addEventListener('input', () => {
  const color = noteTextColorInput.value;
  note.setOptions({ textColor: color });
  if (viewport.getSelectionStyle() !== null) {
    viewport.applyStyleToSelection({ color });
  }
});

noteFontSizeSelect?.addEventListener('change', () => {
  const fontSize = Number(noteFontSizeSelect.value);
  note.setOptions({ fontSize });
  if (viewport.getSelectionStyle() !== null) {
    viewport.applyStyleToSelection({ fontSize });
  }
});

const textPanel = document.getElementById('text-panel');
const fontSizeSelect = document.getElementById('font-size') as HTMLSelectElement | null;
const textColorInput = document.getElementById('text-color') as HTMLInputElement | null;
const alignButtons = document.querySelectorAll<HTMLButtonElement>('#text-panel [data-align]');

function getSelectedTextElement() {
  const ids = select.selectedIds;
  if (ids.length !== 1) return null;
  const el = viewport.store.getAll().find((e) => e.id === ids[0]);
  if (el && el.type === 'text') return el;
  return null;
}

function updateTextPanel() {
  const activeTool = viewport.toolManager.activeTool?.name;
  const selectedText = getSelectedTextElement();
  const show = activeTool === 'text' || selectedText !== null;
  if (textPanel) textPanel.style.display = show ? 'flex' : 'none';

  if (selectedText && fontSizeSelect) {
    fontSizeSelect.value = String(selectedText.fontSize);
  }
  if (selectedText && textColorInput) {
    textColorInput.value = selectedText.color;
  }
  if (selectedText) {
    alignButtons.forEach((b) =>
      b.classList.toggle('active', b.dataset['align'] === selectedText.textAlign),
    );
  }
}

viewport.toolManager.onChange(updateTextPanel);
viewport.store.on('update', updateTextPanel);

fontSizeSelect?.addEventListener('change', () => {
  const fontSize = Number(fontSizeSelect.value);
  text.setOptions({ fontSize });
  if (viewport.getSelectionStyle() !== null) {
    viewport.applyStyleToSelection({ fontSize });
  }
});

alignButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    const align = btn.dataset['align'] as 'left' | 'center' | 'right';
    text.setOptions({ textAlign: align });
    alignButtons.forEach((b) => b.classList.toggle('active', b === btn));
    const sel = getSelectedTextElement();
    if (sel) viewport.store.update(sel.id, { textAlign: align });
  });
});

textColorInput?.addEventListener('input', () => {
  const color = textColorInput.value;
  text.setOptions({ color });
  if (viewport.getSelectionStyle() !== null) {
    viewport.applyStyleToSelection({ color });
  }
});

const colorInput = document.getElementById('tool-color') as HTMLInputElement | null;

colorInput?.addEventListener('input', (e) => {
  const color = (e.target as HTMLInputElement).value;
  if (viewport.getSelectionStyle() !== null) {
    viewport.applyStyleToSelection({ color });
  } else {
    pencil.setOptions({ color });
    arrow.setOptions({ color });
    note.setOptions({ backgroundColor: color });
    text.setOptions({ color });
    shape.setOptions({ strokeColor: color });
  }
});

const shapePanel = document.getElementById('shape-panel');
const shapeKindSelect = document.getElementById('shape-kind') as HTMLSelectElement | null;
const shapeStrokeColorInput = document.getElementById(
  'shape-stroke-color',
) as HTMLInputElement | null;
const shapeFillInput = document.getElementById('shape-fill') as HTMLInputElement | null;
const shapeNoFillBtn = document.getElementById('shape-no-fill') as HTMLButtonElement | null;

function getSelectedShapeElement() {
  const ids = viewport.getSelectedIds();
  if (ids.length !== 1) return null;
  const el = viewport.store.getAll().find((e) => e.id === ids[0]);
  if (el && el.type === 'shape') return el;
  return null;
}

function updateShapePanel() {
  const activeTool = viewport.toolManager.activeTool?.name;
  const selectedShape = getSelectedShapeElement();
  const show = activeTool === 'shape' || selectedShape !== null;
  if (shapePanel) shapePanel.style.display = show ? 'flex' : 'none';

  if (selectedShape && shapeStrokeColorInput) {
    shapeStrokeColorInput.value = selectedShape.strokeColor;
  }
  if (selectedShape && shapeFillInput) {
    shapeFillInput.value = selectedShape.fillColor === 'none' ? '#ffffff' : selectedShape.fillColor;
  }
}

viewport.toolManager.onChange(updateShapePanel);
viewport.store.on('update', updateShapePanel);

shapeKindSelect?.addEventListener('change', () => {
  shape.setOptions({ shape: shapeKindSelect.value as ShapeKind });
});

shapeStrokeColorInput?.addEventListener('input', () => {
  const color = shapeStrokeColorInput.value;
  shape.setOptions({ strokeColor: color });
  if (viewport.getSelectionStyle() !== null) {
    viewport.applyStyleToSelection({ color });
  }
});

shapeFillInput?.addEventListener('input', () => {
  const fillColor = shapeFillInput.value;
  shape.setOptions({ fillColor });
  if (viewport.getSelectionStyle() !== null) {
    viewport.applyStyleToSelection({ fillColor });
  }
});

shapeNoFillBtn?.addEventListener('click', () => {
  shape.setOptions({ fillColor: 'none' });
  if (viewport.getSelectionStyle() !== null) {
    viewport.applyStyleToSelection({ fillColor: 'none' });
  }
});

const arrowPanel = document.getElementById('arrow-panel');
const arrowStrokeStyleSelect = document.getElementById(
  'arrow-stroke-style',
) as HTMLSelectElement | null;
const arrowRoutingSelect = document.getElementById('arrow-routing') as HTMLSelectElement | null;
const arrowResetSegmentsButton = document.getElementById(
  'arrow-reset-segments',
) as HTMLButtonElement | null;

function getSelectedArrowElement() {
  const ids = viewport.getSelectedIds();
  if (ids.length !== 1) return null;
  const el = viewport.store.getAll().find((e) => e.id === ids[0]);
  if (el && el.type === 'arrow') return el;
  return null;
}

function updateArrowPanel() {
  const activeTool = viewport.toolManager.activeTool?.name;
  const selectedArrow = getSelectedArrowElement();
  const show = activeTool === 'arrow' || selectedArrow !== null;
  if (arrowPanel) arrowPanel.style.display = show ? 'flex' : 'none';

  if (arrowStrokeStyleSelect) {
    arrowStrokeStyleSelect.value =
      selectedArrow?.strokeStyle ?? arrow.getOptions().strokeStyle ?? 'solid';
  }
  if (arrowRoutingSelect) {
    arrowRoutingSelect.value = selectedArrow?.routing ?? arrow.getOptions().routing ?? 'bezier';
  }
  if (arrowResetSegmentsButton) {
    arrowResetSegmentsButton.disabled = !(
      selectedArrow?.routing === 'elbow' && selectedArrow.fixedSegments?.length
    );
  }
}

viewport.toolManager.onChange(updateArrowPanel);
viewport.store.on('update', updateArrowPanel);

arrowStrokeStyleSelect?.addEventListener('change', () => {
  const strokeStyle = arrowStrokeStyleSelect.value as 'solid' | 'dashed' | 'dotted';
  arrow.setOptions({ strokeStyle });
  if (viewport.getSelectionStyle() !== null) {
    viewport.applyStyleToSelection({ strokeStyle });
  }
});

arrowRoutingSelect?.addEventListener('change', () => {
  const routing = arrowRoutingSelect.value === 'elbow' ? 'elbow' : 'bezier';
  arrow.setOptions({ routing });
  const selectedArrow = getSelectedArrowElement();
  if (selectedArrow) {
    viewport.transaction(() => viewport.store.update(selectedArrow.id, { routing }));
  }
});

arrowResetSegmentsButton?.addEventListener('click', () => {
  const selectedArrow = getSelectedArrowElement();
  if (selectedArrow) viewport.resetArrowRoute(selectedArrow.id);
});

function syncStyleControls() {
  const style = viewport.getSelectionStyle();
  if (style !== null) {
    if (colorInput && style.color !== undefined) colorInput.value = style.color;
    if (brushSlider && style.strokeWidth !== undefined) {
      brushSlider.value = String(style.strokeWidth);
      if (brushLabel) brushLabel.textContent = `${style.strokeWidth}px`;
      if (brushPreview) {
        const size = Math.max(4, style.strokeWidth + 4);
        brushPreview.style.width = `${size}px`;
        brushPreview.style.height = `${size}px`;
      }
    }
    if (fontSizeSelect && style.fontSize !== undefined) {
      fontSizeSelect.value = String(style.fontSize);
    }
  }
  // Panel visibility must update on every selection change, including deselect (style null).
  updateNotePanel();
  updateTextPanel();
  updateShapePanel();
  updateArrowPanel();
}

viewport.onSelectionChange(syncStyleControls);
viewport.store.on('update', syncStyleControls);

const alignPanel = document.getElementById('align-panel');
const distributeButtons = alignPanel?.querySelectorAll<HTMLButtonElement>('[data-distribute]');
const groupBtn = document.getElementById('group-btn') as HTMLButtonElement | null;
const ungroupBtn = document.getElementById('ungroup-btn') as HTMLButtonElement | null;
const lockBtn = document.getElementById('lock-btn') as HTMLButtonElement | null;

const zorderPanel = document.getElementById('zorder-panel');
const zMap: Record<string, string> = {
  'z-front-btn': 'arrange.bring-to-front',
  'z-forward-btn': 'arrange.bring-forward',
  'z-backward-btn': 'arrange.send-backward',
  'z-back-btn': 'arrange.send-to-back',
};
for (const [btnId, actionId] of Object.entries(zMap)) {
  const btn = document.getElementById(btnId);
  if (!btn) continue;
  const def = viewport.actions.get(actionId);
  if (def) {
    const bindings = viewport.shortcuts.getBindings()[actionId];
    const label = typeof def.label === 'string' ? def.label : actionId;
    btn.title = bindings?.[0] ? `${label} (${bindings[0]})` : label;
  }
  btn.addEventListener('click', () => viewport.actions.run(actionId, { source: 'api' }));
}

function updateAlignPanel(): void {
  const ids = viewport.getSelectedIds();
  const n = ids.length;
  if (alignPanel) alignPanel.style.display = n >= 2 ? 'flex' : 'none';
  distributeButtons?.forEach((btn) => {
    btn.disabled = n < 3;
  });
  if (groupBtn) groupBtn.hidden = n < 2;
  if (ungroupBtn) {
    ungroupBtn.hidden = !ids.some((id) => viewport.store.getById(id)?.groupId);
  }
  if (lockBtn) {
    lockBtn.hidden = ids.length === 0;
    const allLocked = ids.length > 0 && ids.every((id) => viewport.store.getById(id)?.locked);
    lockBtn.textContent = allLocked ? 'Unlock' : 'Lock';
  }
  if (zorderPanel) zorderPanel.hidden = ids.length === 0;
}

groupBtn?.addEventListener('click', () => viewport.groupSelection());
ungroupBtn?.addEventListener('click', () => viewport.ungroupSelection());
lockBtn?.addEventListener('click', () => viewport.toggleLockSelection());

viewport.onSelectionChange(updateAlignPanel);
updateAlignPanel();

alignPanel?.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest('button');
  if (!btn) return;
  const align = btn.dataset['align'];
  const distribute = btn.dataset['distribute'];
  if (align) viewport.alignSelection(align as AlignEdge);
  else if (distribute) viewport.distributeSelection(distribute as DistributeAxis);
});

document.addEventListener('keydown', (e) => {
  if ((e.target as HTMLElement).isContentEditable) return;
  if (e.target instanceof HTMLInputElement) return;

  const map: Record<string, string> = {
    h: 'hand',
    v: 'select',
    p: 'pencil',
    e: 'eraser',
    a: 'arrow',
    n: 'note',
    t: 'text',
    s: 'shape',
    m: 'measure',
  };
  const tool = map[e.key];
  if (tool) {
    setActiveTool(tool);
  }
  if (e.key === 'x') {
    viewport.setSnapToGrid(!viewport.snapToGrid);
    if (snapBtn)
      snapBtn.innerHTML =
        (viewport.snapToGrid ? 'Snap: On' : 'Snap: Off') + '<span class="shortcut">X</span>';
  }
  if (e.key === 'i') {
    fileInput?.click();
  }
});

const undoBtn = document.getElementById('undo') as HTMLButtonElement | null;
const redoBtn = document.getElementById('redo') as HTMLButtonElement | null;

function updateHistoryButtons() {
  if (undoBtn) undoBtn.disabled = !viewport.history.canUndo;
  if (redoBtn) redoBtn.disabled = !viewport.history.canRedo;
}

viewport.history.onChange(updateHistoryButtons);

undoBtn?.addEventListener('click', () => {
  viewport.undo();
});

redoBtn?.addEventListener('click', () => {
  viewport.redo();
});

document.getElementById('fit-btn')?.addEventListener('click', () => viewport.fitToContent());

const snapBtn = document.getElementById('snap-toggle') as HTMLButtonElement | null;

snapBtn?.addEventListener('click', () => {
  viewport.setSnapToGrid(!viewport.snapToGrid);
  if (snapBtn)
    snapBtn.innerHTML =
      (viewport.snapToGrid ? 'Snap: On' : 'Snap: Off') + '<span class="shortcut">X</span>';
});

const guideBtn = document.getElementById('guide-toggle') as HTMLButtonElement | null;

guideBtn?.addEventListener('click', () => {
  viewport.setSmartGuides(!viewport.smartGuides);
  if (guideBtn) guideBtn.textContent = viewport.smartGuides ? 'Guides: On' : 'Guides: Off';
});

// Real-time sync: open this demo in two tabs and toggle Sync in both to see live updates.
// Snapshot-on-join now works — a tab that toggles Sync into an in-progress session pulls the
// current state from a peer and merges it in, so it no longer starts empty.
// Only toggle AFTER the autosave restore above has run — do NOT loadSnapshot while sync is
// active; that would broadcast the whole canvas (we use upsert-merge, not loadSnapshot).
const syncBtn = document.getElementById('sync-toggle') as HTMLButtonElement | null;
let syncClient: SyncClient | null = null;
let syncTransport: BroadcastChannelTransport | null = null;
// One fog plugin and client id for the page: a new plugin would forget fog hidden while Sync was off.
const syncClientId = crypto.randomUUID();
const fogSync = createFogClientPlugin({ manager: fogPlugin.manager });

syncBtn?.addEventListener('click', () => {
  if (syncClient) {
    syncClient.stop();
    syncTransport?.close();
    syncClient = null;
    syncTransport = null;
    syncBtn.textContent = 'Sync: Off';
    syncBtn.setAttribute('aria-pressed', 'false');
    syncBtn.classList.remove('active');
  } else {
    syncTransport = new BroadcastChannelTransport('fieldnotes-demo-sync');
    syncClient = new SyncClient({
      store: viewport.store,
      transport: syncTransport,
      clientId: syncClientId,
      plugins: [fogSync],
    });
    syncClient.start();
    syncBtn.textContent = 'Sync: On';
    syncBtn.setAttribute('aria-pressed', 'true');
    syncBtn.classList.add('active');
  }
});

document.getElementById('save')?.addEventListener('click', () => {
  const json = viewport.exportJSON();
  console.log(`State snapshot (${json.length} bytes)`);
});

document.getElementById('load')?.addEventListener('click', async () => {
  const saved = await autoSave.load();
  if (!saved) {
    console.warn('No saved state found');
    return;
  }
  for (const el of saved.elements) {
    if (el.type === 'html' && 'domId' in el && typeof el.domId === 'string') {
      if (!document.getElementById(el.domId)) {
        document.body.appendChild(createDemoWidget(el.domId));
      }
    }
  }
  viewport.loadState(saved);
  syncGridPanelFromStore();
  console.log('State restored from auto-save');
});

function loadSampleBoard(): void {
  const elements = createSampleBoard(viewport.layerManager.activeLayerId);
  viewport.transaction(() => {
    viewport.removeElements(viewport.store.getAll().map((element) => element.id));
    for (const element of elements) viewport.store.add(element);
  });
  viewport.fitToContent();
  syncGridPanelFromStore();
}

document.getElementById('sample')?.addEventListener('click', loadSampleBoard);

const exportPaddingCheckbox = document.getElementById('export-padding') as HTMLInputElement | null;
const exportBackgroundInput = document.getElementById('export-bg') as HTMLInputElement | null;
let exportBackgroundSelected = false;
exportBackgroundInput?.addEventListener('input', () => {
  exportBackgroundSelected = true;
});

document.getElementById('export-png')?.addEventListener('click', async () => {
  const padding = exportPaddingCheckbox?.checked ? 20 : 0;
  const scale = Number(
    (document.getElementById('export-scale') as HTMLSelectElement | null)?.value ?? 2,
  );
  const blob = await exportImage(viewport, {
    scale,
    padding,
    ...(exportBackgroundSelected && exportBackgroundInput
      ? { background: exportBackgroundInput.value }
      : {}),
  });
  if (!blob) {
    console.warn('Nothing to export');
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'canvas-export.png';
  a.click();
  URL.revokeObjectURL(url);
});

const layersList = document.getElementById('layers-list');

function renderLayersPanel() {
  if (!layersList) return;
  const layers = viewport.layerManager.getLayers().reverse();
  const activeId = viewport.layerManager.activeLayerId;

  layersList.innerHTML = '';
  for (const layer of layers) {
    const li = document.createElement('li');
    li.className = layer.id === activeId ? 'active' : '';

    const visBtn = document.createElement('button');
    visBtn.textContent = layer.visible ? '👁' : '🚫';
    visBtn.className = layer.visible ? 'on' : '';
    visBtn.title = layer.visible ? 'Hide layer' : 'Show layer';
    visBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      viewport.layerManager.setLayerVisible(layer.id, !layer.visible);
    });

    const nameSpan = document.createElement('span');
    nameSpan.className = 'layer-name';
    nameSpan.textContent = layer.name;
    nameSpan.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      const input = document.createElement('input');
      input.value = layer.name;
      input.style.cssText =
        'width:100%;font-size:13px;border:1px solid #4a9eff;border-radius:3px;padding:1px 4px;';
      nameSpan.replaceWith(input);
      input.focus();
      input.select();
      const finish = () => {
        const newName = input.value.trim() || layer.name;
        viewport.layerManager.renameLayer(layer.id, newName);
      };
      input.addEventListener('blur', finish);
      input.addEventListener('keydown', (ke) => {
        if (ke.key === 'Enter') input.blur();
        if (ke.key === 'Escape') {
          input.value = layer.name;
          input.blur();
        }
      });
    });

    const lockBtn = document.createElement('button');
    lockBtn.textContent = layer.locked ? '🔒' : '🔓';
    lockBtn.className = layer.locked ? 'on' : '';
    lockBtn.title = layer.locked ? 'Unlock layer' : 'Lock layer';
    lockBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      viewport.layerManager.setLayerLocked(layer.id, !layer.locked);
    });

    const deleteBtn = document.createElement('button');
    deleteBtn.textContent = '✕';
    deleteBtn.title = 'Delete layer';
    deleteBtn.style.fontSize = '12px';
    deleteBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      try {
        viewport.layerManager.removeLayer(layer.id);
      } catch {
        // Can't remove last layer
      }
    });

    li.addEventListener('click', () => {
      viewport.layerManager.setActiveLayer(layer.id);
    });

    li.appendChild(visBtn);
    li.appendChild(nameSpan);
    li.appendChild(lockBtn);
    li.appendChild(deleteBtn);
    layersList.appendChild(li);
  }
}

viewport.layerManager.on('change', renderLayersPanel);
renderLayersPanel();

document.getElementById('add-layer')?.addEventListener('click', () => {
  viewport.layerManager.createLayer();
});

// Template panel
const templatePanel = document.getElementById('template-panel');
const templateShapeSelect = document.getElementById('template-shape') as HTMLSelectElement | null;
const templateFeetInput = document.getElementById('template-feet') as HTMLInputElement | null;
const templateFillInput = document.getElementById('template-fill') as HTMLInputElement | null;
const templateNoFillBtn = document.getElementById('template-no-fill') as HTMLButtonElement | null;
const templateStrokeInput = document.getElementById('template-stroke') as HTMLInputElement | null;
const templateRenderStyleSelect = document.getElementById(
  'template-render-style',
) as HTMLSelectElement | null;

function updateTemplatePanel() {
  const activeTool = viewport.toolManager.activeTool?.name;
  if (templatePanel) templatePanel.style.display = activeTool === 'template' ? 'flex' : 'none';
}

viewport.toolManager.onChange(updateTemplatePanel);

templateShapeSelect?.addEventListener('change', () => {
  template.setOptions({
    templateShape: templateShapeSelect.value as 'circle' | 'cone' | 'line' | 'square',
  });
});

templateFillInput?.addEventListener('input', () => {
  const hex = templateFillInput.value;
  template.setOptions({ fillColor: hex + '33' });
});

templateNoFillBtn?.addEventListener('click', () => {
  template.setOptions({ fillColor: 'transparent' });
});

templateStrokeInput?.addEventListener('input', () => {
  template.setOptions({ strokeColor: templateStrokeInput.value });
});

templateFeetInput?.addEventListener('input', () => {
  const feet = Number(templateFeetInput.value);
  if (feet > 0) template.setOptions({ feetPerCell: feet });
});

templateRenderStyleSelect?.addEventListener('change', () => {
  template.setOptions({
    renderStyle: templateRenderStyleSelect.value as 'cells' | 'geometric',
  });
});

// Measure panel
const measurePanel = document.getElementById('measure-panel');
const measureFeetInput = document.getElementById('measure-feet') as HTMLInputElement | null;

function updateMeasurePanel() {
  const activeTool = viewport.toolManager.activeTool?.name;
  if (measurePanel) measurePanel.style.display = activeTool === 'measure' ? 'flex' : 'none';
}

viewport.toolManager.onChange(updateMeasurePanel);

measureFeetInput?.addEventListener('input', () => {
  const feet = Number(measureFeetInput.value);
  if (feet > 0) measure.setOptions({ feetPerCell: feet });
});

// Eraser panel
const eraserPanel = document.getElementById('eraser-panel');
const eraserModeSelect = document.getElementById('eraser-mode') as HTMLSelectElement | null;

function updateEraserPanel() {
  const activeTool = viewport.toolManager.activeTool?.name;
  if (eraserPanel) eraserPanel.style.display = activeTool === 'eraser' ? 'flex' : 'none';
}

viewport.toolManager.onChange(updateEraserPanel);

eraserModeSelect?.addEventListener('change', () => {
  eraser.setOptions({ mode: eraserModeSelect.value as 'partial' | 'stroke' });
});

const gridToggleBtn = document.getElementById('grid-toggle') as HTMLButtonElement | null;
const gridTypeSelect = document.getElementById('grid-type') as HTMLSelectElement | null;
const hexOrientationSelect = document.getElementById('hex-orientation') as HTMLSelectElement | null;
const gridCellSizeInput = document.getElementById('grid-cell-size') as HTMLInputElement | null;
const gridCellSizeLabel = document.getElementById('grid-cell-size-label');
const gridColorInput = document.getElementById('grid-color') as HTMLInputElement | null;

let gridActive = false;

function updateHexOrientationVisibility() {
  if (hexOrientationSelect) {
    hexOrientationSelect.style.display = gridTypeSelect?.value === 'hex' ? '' : 'none';
  }
}

updateHexOrientationVisibility();

function addOrUpdateGrid() {
  if (!gridActive) return;
  gridController.add({
    gridType: (gridTypeSelect?.value as 'square' | 'hex') ?? 'hex',
    hexOrientation: (hexOrientationSelect?.value as 'pointy' | 'flat') ?? 'pointy',
    cellSize: Number(gridCellSizeInput?.value ?? 40),
    strokeColor: gridColorInput?.value ?? '#000000',
    strokeWidth: 1,
    opacity: 0.3,
  });
}

gridToggleBtn?.addEventListener('click', () => {
  gridActive = !gridActive;
  if (gridActive) {
    addOrUpdateGrid();
    gridToggleBtn.textContent = 'Grid: On';
    gridToggleBtn.classList.add('active');
  } else {
    gridController.remove();
    gridToggleBtn.textContent = 'Grid: Off';
    gridToggleBtn.classList.remove('active');
  }
});

gridTypeSelect?.addEventListener('change', () => {
  updateHexOrientationVisibility();
  if (gridActive) addOrUpdateGrid();
});

hexOrientationSelect?.addEventListener('change', () => {
  if (gridActive) addOrUpdateGrid();
});

gridCellSizeInput?.addEventListener('input', () => {
  if (gridCellSizeLabel) gridCellSizeLabel.textContent = gridCellSizeInput.value;
  if (gridActive) {
    gridController.update({ cellSize: Number(gridCellSizeInput.value) });
  }
});

gridColorInput?.addEventListener('input', () => {
  if (gridActive) {
    gridController.update({ strokeColor: gridColorInput.value });
  }
});

function syncGridPanelFromStore() {
  const grid = viewport.store
    .getElementsByType('extension')
    .find((element) => element.extensionType === 'vtt:grid');
  gridActive = !!grid;
  if (gridToggleBtn) {
    gridToggleBtn.textContent = gridActive ? 'Grid: On' : 'Grid: Off';
    if (gridActive) gridToggleBtn.classList.add('active');
    else gridToggleBtn.classList.remove('active');
  }
  if (grid) {
    if (gridTypeSelect) gridTypeSelect.value = String(grid.data['gridType']);
    if (hexOrientationSelect) hexOrientationSelect.value = String(grid.data['hexOrientation']);
    if (gridCellSizeInput) gridCellSizeInput.value = String(grid.data['cellSize']);
    if (gridCellSizeLabel) gridCellSizeLabel.textContent = String(grid.data['cellSize']);
    if (gridColorInput) gridColorInput.value = String(grid.data['strokeColor']);
    updateHexOrientationVisibility();
  }
}

syncGridPanelFromStore();

const fogTool = new FogTool(fogPlugin.manager);
viewport.toolManager.register(fogTool);
const fogToggleBtn = document.getElementById('fog-toggle');
const fogRevealBtn = document.getElementById('fog-reveal');
const fogHideBtn = document.getElementById('fog-hide');
const fogViewSelect = document.getElementById('fog-view') as HTMLSelectElement | null;

function setButtonPressed(button: HTMLElement | null, pressed: boolean) {
  button?.setAttribute('aria-pressed', String(pressed));
  button?.classList.toggle('active', pressed);
}

function syncFogPanel() {
  const fogOn = fogPlugin.manager.getState() !== null;
  if (fogToggleBtn) fogToggleBtn.textContent = fogOn ? 'Fog: On' : 'Fog: Off';
  setButtonPressed(fogToggleBtn, fogOn);
  const brush = viewport.toolManager.activeTool?.name === 'fog' && fogTool.getOptions().operation;
  setButtonPressed(fogRevealBtn, brush === 'reveal');
  setButtonPressed(fogHideBtn, brush === 'conceal');
}

function applyFogView() {
  fogPlugin.manager.setViewMode(fogViewSelect?.value === 'player' ? 'player' : 'editor');
}

function useFogBrush(operation: FogOperation) {
  fogTool.setOptions({ operation });
  setActiveTool('fog');
  syncFogPanel();
}

fogToggleBtn?.addEventListener('click', () => {
  if (fogPlugin.manager.getState()) {
    fogPlugin.manager.disable();
    return;
  }
  const rect = viewport.domLayer.getBoundingClientRect();
  const from = viewport.camera.screenToWorld({ x: 0, y: 0 });
  const to = viewport.camera.screenToWorld({ x: rect.width, y: rect.height });
  fogPlugin.manager.initialize({
    bounds: { x: from.x, y: from.y, w: to.x - from.x, h: to.y - from.y },
  });
  applyFogView();
});
fogRevealBtn?.addEventListener('click', () => useFogBrush('reveal'));
fogHideBtn?.addEventListener('click', () => useFogBrush('conceal'));
fogViewSelect?.addEventListener('change', applyFogView);
fogPlugin.manager.on('change', syncFogPanel);
viewport.toolManager.onChange(syncFogPanel);
// The view mode is separate from the fog state, so fog restored or synced later is drawn too.
applyFogView();
syncFogPanel();

viewport.logPerformance(2000);

const info = document.getElementById('info');
if (info) {
  const updateInfo = () => {
    const { x, y } = viewport.camera.position;
    const z = viewport.camera.zoom;
    const tool = viewport.toolManager.activeTool?.name ?? 'none';
    info.textContent = `${tool} · ${z.toFixed(2)}x · (${x.toFixed(0)}, ${y.toFixed(0)}) · Scroll=pan · Ctrl/⌘+scroll=zoom · Space+drag=pan · Shift+1=fit · V/H/P/E=tools`;
  };
  viewport.camera.onChange(updateInfo);
  viewport.toolManager.onChange(updateInfo);
  updateInfo();
  info.title = 'Click to reset zoom to 100%';
  info.addEventListener('click', () => {
    const rect = viewport.domLayer.getBoundingClientRect();
    viewport.camera.zoomAt(1, { x: rect.width / 2, y: rect.height / 2 });
  });
}

(window as unknown as Record<string, unknown>).__fieldnotes_viewport = viewport;
(window as unknown as Record<string, unknown>).__fieldnotes_export = {
  exportImage,
  exportSvg,
  exportPdf,
};
(window as unknown as Record<string, unknown>).__fieldnotes_set_text_font_family =
  setTextFontFamily;
(window as unknown as Record<string, unknown>).__fieldnotes_fog_manager = fogPlugin.manager;
(window as unknown as { viewport: typeof viewport }).viewport = viewport;
(window as unknown as Record<string, unknown>).__fieldnotes_grid_controller = gridController;
// Element hit-testing probe (world coordinates); exposed for e2e.
(window as unknown as Record<string, unknown>).__fieldnotes_hit_test = (
  x: number,
  y: number,
  respectLayerLock?: boolean,
) => viewport.getElementAt({ x, y }, { respectLayerLock })?.id ?? null;
// Remote laser trails (a peer's laser presence would feed this); exposed for e2e.
(window as unknown as Record<string, unknown>).__fieldnotes_remote_laser = new RemoteLaserOverlay(
  viewport,
);
// Remote map pings (a peer's ping presence would feed this); exposed for e2e.
const remotePingOverlay = new RemotePingOverlay(viewport);
(window as unknown as Record<string, unknown>).__fieldnotes_remote_ping = remotePingOverlay;

// Long-press / keyboard pings, always available alongside the active tool.
// The veto avoids double pings while the dedicated ping tool is active.
const pingInput = new PingInput(container, viewport.camera, {
  longPressEnabled: true, // opt-in: the demo showcases the hold-to-ping gesture
  shouldPing: () => viewport.toolManager.activeTool?.name !== 'ping',
});
pingInput.onPing((emission) => remotePingOverlay.apply('self', toPingPresence(emission)));
(window as unknown as Record<string, unknown>).__fieldnotes_ping_input = pingInput;

// Shared live ruler (a peer's measure presence would feed this); exposed for e2e.
const remoteMeasureOverlay = new RemoteMeasureOverlay(viewport);
(window as unknown as Record<string, unknown>).__fieldnotes_remote_measure = remoteMeasureOverlay;
const measureEmissions: MeasurePresence[] = [];
(window as unknown as Record<string, unknown>).__fieldnotes_measure_emissions = measureEmissions;
measure.onMeasurement((emission) => {
  const presence = toMeasurePresence(emission);
  measureEmissions.push(presence);
  // Exercise the full emission → presence → overlay path locally, like the
  // ping demo's 'self' pulses. Side effect: after release the demo shows the
  // remote linger+fade on the measurer's own screen.
  remoteMeasureOverlay.apply('self', presence);
});

// Grid-aware movement path (a peer's path presence would feed this); exposed for e2e.
const remotePathOverlay = new RemotePathOverlay(viewport);
(window as unknown as Record<string, unknown>).__fieldnotes_remote_path = remotePathOverlay;
const pathEmissions: PathPresence[] = [];
const pathCommits: PathEmission[] = [];
(window as unknown as Record<string, unknown>).__fieldnotes_path_emissions = pathEmissions;
(window as unknown as Record<string, unknown>).__fieldnotes_path_commits = pathCommits;
path.onPath((emission) => {
  const presence = toPathPresence(emission);
  pathEmissions.push(presence);
  remotePathOverlay.apply('self', presence);
});
path.onCommit((emission) => pathCommits.push(emission));

// Movement tracking for the selected token; exposed for e2e. Its live drag loops back like the path's.
const movement = new MovementTracker(viewport);
const remoteMovementOverlay = new RemoteMovementOverlay(viewport);
(window as unknown as Record<string, unknown>).__fieldnotes_movement = movement;
movement.onMovement((emission) => {
  const presence = toMovementPresence(emission);
  if (presence) remoteMovementOverlay.apply('self', presence);
});
const MOVEMENT_TRACKING: MovementTrackOptions = {
  epoch: 'demo',
  bands: [
    { feet: 30, color: DEFAULT_MOVEMENT_BANDS_COLORS[0] },
    { feet: 60, color: DEFAULT_MOVEMENT_BANDS_COLORS[1] },
  ],
  visibility: 'all',
};
const TELEPORT: MovementKind = {
  id: 'teleport',
  label: 'Teleport',
  counts: false,
  maxFeet: 30,
};
const teleportEffects = connectTeleportEffect({
  viewport,
  movement,
  fog: fogPlugin.manager,
  kindId: TELEPORT.id,
});
(window as unknown as Record<string, unknown>).__fieldnotes_effects = {
  active: () => teleportEffects.active(),
  peakActive: () => teleportEffects.peakActive(),
  resetPeak: () => teleportEffects.resetPeak(),
  setEnabled: (on: boolean) => teleportEffects.setEnabled(on),
  play: (count: number, durationMs: number) => teleportEffects.stress(count, durationMs),
};
const movementTrackBtn = document.getElementById('movement-track') as HTMLButtonElement | null;
const movementResetBtn = document.getElementById('movement-reset') as HTMLButtonElement | null;
const teleportBtn = document.getElementById('movement-teleport') as HTMLButtonElement | null;

function selectedToken(): string | null {
  const ids = viewport.getSelectedIds();
  return ids.length === 1 ? (ids[0] ?? null) : null;
}

function updateMovementButtons(): void {
  const id = selectedToken();
  const tracked = id !== null && movement.isTracked(id);
  if (movementTrackBtn) {
    movementTrackBtn.disabled = id === null;
    movementTrackBtn.classList.toggle('active', tracked);
    movementTrackBtn.setAttribute('aria-pressed', String(tracked));
  }
  if (movementResetBtn) movementResetBtn.disabled = !tracked;
  if (teleportBtn) teleportBtn.disabled = id === null;
}

viewport.onSelectionChange(updateMovementButtons);
updateMovementButtons();

movementTrackBtn?.addEventListener('click', () => {
  const id = selectedToken();
  if (id === null) return;
  if (movement.isTracked(id)) movement.untrack(id);
  else movement.track(id, MOVEMENT_TRACKING);
  updateMovementButtons();
});
movementResetBtn?.addEventListener('click', () => {
  const id = selectedToken();
  if (id !== null) movement.reset(id);
});
teleportBtn?.addEventListener('click', () => {
  const id = selectedToken();
  if (id !== null) movement.startPlacement(id, TELEPORT);
});

// Shared presence: a peer's awareness frames would feed this roster; exposed for e2e.
const awarenessRoster = new PeerRoster();
const remoteCursorOverlay = new RemoteCursorOverlay(viewport, awarenessRoster);
(window as unknown as Record<string, unknown>).__fieldnotes_awareness = {
  roster: awarenessRoster,
  cursors: remoteCursorOverlay,
};

// "g" pings at the cursor ("p" is taken by the pencil tool).
document.addEventListener('keydown', (e) => {
  if ((e.target as HTMLElement).isContentEditable) return;
  if (e.target instanceof HTMLInputElement) return;
  if (e.key === 'g') pingInput.pingAtPointer();
});

// Camera bookmarks / focus requests: CameraAnimator drives the viewport's
// camera and RemoteFocusReceiver (role 'player') applies focus presence
// frames the way a DM's "bring everyone here" would — animating to the
// target, freezing on any local input mid-flight, and marking arrival with
// one pulse (delegated to the same overlay the map pings use).
const cameraWrapperEl = viewport.domLayer.parentElement;
if (!cameraWrapperEl) throw new Error('Missing viewport wrapper');
const cameraAnimator = new CameraAnimator(cameraWrapperEl, viewport.camera, {
  getCanvasSize: () => viewport.getCanvasSize(),
});
const focusReceiver = new RemoteFocusReceiver(viewport, {
  role: 'player',
  animator: cameraAnimator,
});
// Demo-only e2e hook, mirroring __fieldnotes_remote_ping / __fieldnotes_remote_measure.
(window as unknown as Record<string, unknown>)['__fieldnotes_focus'] = {
  animator: cameraAnimator,
  receiver: focusReceiver,
  capture: () => captureCameraView(viewport),
  focus: (view: CameraView, audience: FocusAudience = 'all') =>
    focusReceiver.apply('demo-dm', toFocusPresence(view, audience)),
};

function mulberry32(seed: number): () => number {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seedBench(count: number): void {
  const rand = mulberry32(42);
  const layerId = viewport.layerManager.activeLayerId;

  for (let i = 0; i < count; i++) {
    const points = [];
    let x = 0;
    let y = 0;
    const n = 10 + Math.floor(rand() * 30);
    for (let j = 0; j < n; j++) {
      x += (rand() - 0.5) * 60;
      y += (rand() - 0.5) * 60;
      points.push({ x, y, pressure: 0.3 + rand() * 0.6 });
    }
    viewport.store.add(
      createStroke({
        position: { x: rand() * 4000 - 500, y: rand() * 3000 - 500 },
        points,
        color: '#1565c0',
        width: 2 + rand() * 3,
        layerId,
      }),
    );
  }

  for (let i = 0; i < 10; i++) {
    viewport.store.add(
      createNote({
        position: { x: rand() * 4000 - 500, y: rand() * 3000 - 500 },
        size: { w: 160, h: 90 },
        text: `bench note ${i}`,
        layerId,
      }),
    );
  }

  viewport.store.add(
    gridElementTypeDefinition.wrap(
      createGrid({
        gridType: 'hex',
        hexOrientation: 'pointy',
        cellSize: 40,
        strokeColor: '#888888',
        strokeWidth: 1,
        opacity: 0.3,
        layerId,
      }),
    ),
  );

  viewport.fitToContent();
  console.log(`[bench] seeded ${count} strokes + 10 notes + 1 hex grid`);
  viewport.logPerformance();

  const hud = document.getElementById('bench-hud');
  if (!hud) return;
  hud.hidden = false;
  const writeHud = (): void => {
    const { fps, avgFrameMs, p95FrameMs } = viewport.getRenderStats();
    hud.textContent = `${viewport.store.count} elements · ${fps} fps · avg ${avgFrameMs} ms · p95 ${p95FrameMs} ms`;
  };
  writeHud();
  setInterval(writeHud, 500);
}

if (benchCount) seedBench(benchCount);
