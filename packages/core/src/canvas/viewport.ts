import { Camera } from './camera';
import { InputHandler } from './input-handler';
import { bindActionState } from './action-state-bindings';
import type { ShortcutsApi } from './shortcut-map';
import { ActionRegistry } from '../actions/action-registry';
import type { ActionContext, ActionsApi } from '../actions/types';
import { createLinkActions, createToolAction } from '../actions/builtin-actions';
import { buildContextMenuItems } from '../actions/context-menu-items';
import { createEditTextAction } from '../actions/edit-text-action';
import { createArrangeActions } from '../actions/arrange-actions';
import { Background } from './background';
import type { ResolvedTheme, Theme } from './theme';
import { ThemeController } from './theme-controller';
import { ElementStore } from '../elements/element-store';
import { ElementRenderer } from '../elements/element-renderer';
import { setElbowVisibleLayers } from '../elements/elbow-cache';
import { NoteEditor } from '../elements/note-editor';
import type { CanvasElement, FlipAxis, HtmlElement } from '../elements/types';
import type { Point, Bounds } from '../core/types';
import { ContextMenu } from './context-menu';
import type { Minimap } from './minimap';
import { createWrapper, createCanvas, createDomLayer, createPaintStack } from './viewport-dom';
import { applyBoardTheme } from './viewport-dom';
import { HybridRenderSurface } from './hybrid-render-surface';
import { getElementsBoundingBox } from '../elements/bounds';
import { ToolManager } from '../tools/tool-manager';
import type { ToolContext } from '../tools/types';
import type { SelectTool } from '../tools/select-tool';
import { hitTest, selectableIds } from '../tools/select-hit';
import { HistoryStack } from '../history/history-stack';
import { HistoryRecorder } from '../history/history-recorder';
import { InsertQueue } from './insert-queue';
import { ContentInserter, textToolStyle } from './content-inserter';
import type { AddShapeOptions, InsertElementsOptions } from './content-inserter';
import { buildElements, type ElementSkeleton } from '../elements/skeleton';
import { getBoundText, getBoundTextContainerId, writeBoundText } from '../elements/bound-text';
import { exportState as exportCanvasState, parseState } from '../core/state-serializer';
import type { ExportImageOptions } from './export-image';
import type { ExportSvgOptions } from './export-svg';
import type { ExportPdfOptions } from './export-pdf';
import { completeExportOptions } from './export-viewport';
import type { CanvasState, ImportableCanvasState } from '../core/state-serializer';
import { LayerManager } from '../layers/layer-manager';
import { InteractMode } from './interact-mode';
import { EmbeddedMode } from './embedded-mode';
import { bindWrapperEvents } from './wrapper-events';
import { DomNodeManager, htmlPlaceholderText } from './dom-node-manager';
import { RenderLoop } from './render-loop';
import type { OverlayRenderer } from './render-loop';
import type { HtmlPainter, HtmlPainterRegistry } from './html-painter-registry';
import type { HtmlPaintDiagnostic } from '../canvas/html-paint-diagnostics';
import { HtmlElements } from './html-elements';
import { loadViewportState } from './state-loader';
import { ElementRegistry } from '../elements/element-registry';
import { getDefaultElementRegistry } from '../elements/default-registry';
import { logRenderStats } from './render-stats';
import type { RenderStatsSnapshot } from './render-stats';
import { LayerCache } from './layer-cache';
import { MarginViewport } from './margin-viewport';
import type { ElementStyle } from '../elements/element-style';
import { ConstraintServiceProxy } from '../core/constraint-service';
import { SelectionOps } from './selection-ops';
import { SelectionTracker, isSelectionSource } from './selection-tracker';
import type { SelectionStyleDetails } from './selection-ops';
import type { AlignEdge, DistributeAxis } from './selection-ops';
import { FrameOps } from './frame-ops';
import { ViewportInteractions } from './viewport-interactions';
import type { RotateDirection } from './selection-rotate';
import { ActivationController } from './activation-controller';
import type { ActivationOptions, ElementActivationEvent } from './element-activation';
import { createRenderHooks, registerOverlayHook } from './render-hooks';
import type { RenderHooks } from './render-hooks';
import { configureRenderer } from './renderer-setup';
import { bindStoreListeners } from './store-bindings';
import { PluginStateManager } from '../core/plugin-state-manager';
import type { NotificationController } from '../core/plugin-state-manager';
import { PluginHost } from './plugin-host';
import type { HitTestOptions, ViewportOptions } from './viewport-options';
import type { ServiceKey } from '../core/service-key';
import { notifyEach, reportFailure } from '../core/report-failure';
import { ContextLossGuard } from './context-loss-guard';
import { getHierarchyClosure } from '../elements/hierarchy-ops';
import { LinkController } from './link-controller';
import { watchPixelDensity } from './pixel-density';
import { MotionSource, type MotionSetting } from './motion';
import type { PresentationApi } from './presentation';
import {
  coreActionsPlugin,
  createFeatureHost,
  INERT_PALETTE,
  INERT_PRESENTATION,
  INERT_SHORTCUTS_HELP,
  type FeatureHost,
} from './feature-host';
import { BoardStringsSource, formatString, legacyStrings, own } from './board-strings';
import type { BoardStrings, BoardStringsInput, StringEntry, StringValues } from './board-strings';
import { boardA11yFeature } from './features/a11y-feature';
import type { PaletteApi } from './command-palette';
import type { ShortcutsHelpApi } from './shortcuts-help';
export type {
  PluginConfigureContext,
  PluginStartContext,
  RequiredCapabilities,
  ViewportPlugin,
} from './viewport-plugin';

export type { AlignEdge, DistributeAxis } from './selection-ops';
export type { RotateDirection } from './selection-rotate';
export type { ViewportOptions, HitTestOptions } from './viewport-options';

/** What `exportImage`/`exportSvg`/`exportPdf` read from a viewport. */
export interface ExportDefaults {
  store: ElementStore;
  layerManager: LayerManager;
  /** `options` completed with this viewport's registry, render hooks, theme and html painters. */
  options<T extends ExportImageOptions | ExportSvgOptions | ExportPdfOptions>(options?: T): T;
}

const EMPTY_IDS: string[] = [];

const isMac = (): boolean => /Mac|iPhone|iPad|iPod/.test(navigator.platform);

function noop(): void {
  // Stable unsubscribe handle for listeners that can never fire.
}

export class Viewport {
  readonly camera: Camera;
  readonly store: ElementStore;
  readonly layerManager: LayerManager;
  readonly toolManager: ToolManager;
  readonly history: HistoryStack;
  readonly elementRegistry: ElementRegistry;
  readonly domLayer: HTMLDivElement;
  private readonly canvasEl: HTMLCanvasElement;
  private readonly paintStack: HTMLDivElement;
  private readonly wrapper: HTMLDivElement;
  private readonly motion: MotionSource;
  private readonly contextLossGuard: ContextLossGuard;
  private readonly disposers: (() => void)[] = [];
  private readonly actionRegistry: ActionRegistry;
  private readonly inputHandler: InputHandler;
  private presentationApi: PresentationApi | null = null;
  private commandPalette: PaletteApi | null = null;
  private shortcutsHelpDialog: ShortcutsHelpApi | null = null;
  private readonly background: Background;
  private readonly themes: ThemeController;
  private readonly strings: BoardStringsSource;
  private destroyed = false;
  private readonly destroyListeners = new Set<() => void>();
  private readonly renderer: ElementRenderer;
  private readonly noteEditor: NoteEditor;
  readonly historyRecorder: HistoryRecorder;
  private readonly insertQueue: InsertQueue;
  private readonly inserter: ContentInserter;
  private transactionDepth = 0;
  private readonly selectionOps: SelectionOps;
  private readonly frameOps: FrameOps;
  readonly toolContext: ToolContext;
  private readonly marginViewport: MarginViewport;
  private readonly layerCache: LayerCache;
  private readonly hybridSurface: HybridRenderSurface;
  private _snapToGrid = false;
  private _smartGuides = false;
  private readonly renderLoop: RenderLoop;
  private readonly _renderHooks: RenderHooks;
  private readonly pluginStateManager: PluginStateManager;
  private readonly pluginHost: PluginHost;
  private readonly domNodeManager: DomNodeManager;
  private readonly interactMode: InteractMode;
  private readonly embeddedMode: EmbeddedMode | null = null;
  private readonly wheelPassThroughListeners = new Set<(e: WheelEvent) => void>();
  private readonly onHtmlElementMount?: (
    elementId: string,
    domId: string | undefined,
    container: HTMLDivElement,
  ) => void;
  private readonly dropHandler: ViewportOptions['onDrop'];
  private readonly onOpenLink: ViewportOptions['onOpenLink'];
  private readonly links: LinkController;
  readonly constraintProxy = new ConstraintServiceProxy();
  private readonly interactions: ViewportInteractions;
  private contextMenu: ContextMenu | null = null;
  private minimap: Minimap | null = null;
  private readonly html: HtmlElements;
  private readonly activationController: ActivationController;
  private readonly resizeListeners = new Set<() => void>();
  private readonly selectionTracker: SelectionTracker;
  private readonly features: FeatureHost;
  private readonly stateChangeListeners = new Set<() => void>();

  constructor(
    private readonly container: HTMLElement,
    options: ViewportOptions = {},
  ) {
    this.strings = new BoardStringsSource(options.strings, legacyStrings(options));
    this.disposers.push(() => this.strings.dispose());
    this.themes = new ThemeController(options.theme ?? 'light', (t) => this.applyTheme(t));
    this.disposers.push(() => this.themes.dispose());
    this.camera = new Camera(options.camera);
    this.background = new Background(options.background);
    this.background.setTheme(this.theme);
    this.elementRegistry =
      options.elementRegistry ?? new ElementRegistry(getDefaultElementRegistry());
    this.store = new ElementStore(this.elementRegistry);
    const names = (): BoardStrings['names'] => this.strings.get().names;
    this.layerManager = new LayerManager(this.store, (n) => formatString(names().layer, { n }));
    this.html = new HtmlElements({
      store: this.store,
      getDomNodeManager: () => this.domNodeManager,
      markAllLayersDirty: () => this.renderLoop.markAllLayersDirty(),
      requestRender: () => this.requestRender(),
    });
    setElbowVisibleLayers(this.store, (id) => this.layerManager.isLayerVisible(id));
    this.toolManager = new ToolManager();
    this.selectionTracker = new SelectionTracker({
      store: this.store,
      getSelectTool: () => this.getSelectTool(),
      getSelectedIds: () => this.getSelectedIds(),
      getCurrentTransactionId: () => this.historyRecorder.currentTransactionId,
    });
    this.actionRegistry = new ActionRegistry(
      () => this.currentActionContext(),
      () => this.strings.get().actions,
      (name) => own(this.strings.input()?.tools, name),
    );
    const unsubToolRegister = this.toolManager.onRegister((tool) => {
      if (isSelectionSource(tool)) this.selectionTracker.attach(tool);
      if (!this.actionRegistry.get('tool.' + tool.name)) {
        this.actionRegistry.register(
          createToolAction(
            tool.name,
            {
              switchTool: (n: string) => this.toolContext.switchTool?.(n),
              isToolActive: () => this.inputHandler.isToolGestureActive,
              hasTool: (n: string) => this.toolManager.getTool(n) !== undefined,
              isCurrent: (n: string) => this.toolManager.activeTool?.name === n,
            },
            tool,
          ),
        );
      }
    });
    this.disposers.push(unsubToolRegister, () => this.selectionTracker.dispose());
    const existingSelect = this.getSelectTool();
    if (existingSelect && isSelectionSource(existingSelect)) {
      this.selectionTracker.attach(existingSelect);
    }
    this.renderer = new ElementRenderer();
    this.renderer.setStrings(this.strings.get());
    this.disposers.push(() => this.renderer.clearImageCache());
    const reportImageError = configureRenderer({
      renderer: this.renderer,
      theme: this.theme,
      store: this.store,
      camera: this.camera,
      elementRegistry: this.elementRegistry,
      html: this.html,
      onImageError: options.onImageError,
      markLayerDirty: (id) => this.renderLoop.markLayerDirty(id),
      requestRender: () => this.requestRender(),
    });
    this.noteEditor = new NoteEditor({
      fontSizePresets: options.fontSizePresets,
      toolbar: options.toolbar,
      strings: () => this.strings.get(),
      board: () => this.wrapper,
    });
    this.noteEditor.setTheme(this.theme);
    this.noteEditor.setOnInput((id) => this.interactions.liveFitHeight(id));
    this.noteEditor.setOnAbandon((id) => this.interactions.abandonEditHistory(id));
    this.noteEditor.setHistoryHooks(
      (id) => this.interactions.beginEditHistory(id),
      (id) => this.interactions.commitEditHistory(id),
    );
    this.onHtmlElementMount = options.onHtmlElementMount;
    this.dropHandler = options.onDrop;
    this.onOpenLink = options.onOpenLink;
    this.history = new HistoryStack();
    this.historyRecorder = new HistoryRecorder(this.store, this.history, this.layerManager);
    // inputHandler is assigned later in this constructor; these closures run only at insert time.
    this.insertQueue = new InsertQueue({
      recorder: this.historyRecorder,
      isGestureActive: () => this.inputHandler.isToolGestureActive,
      flushPendingHistory: () => this.inputHandler.flushPendingHistory(),
      transaction: (run) => this.transaction(run),
    });
    const unsubRecorderEnd = this.historyRecorder.onTransactionEnd(() =>
      this.selectionTracker.flushPendingPrune(),
    );
    this.selectionOps = new SelectionOps({
      store: this.store,
      recorder: this.historyRecorder,
      getSelectedIds: () => this.getSelectedIds(),
      requestRender: () => this.requestRender(),
      elementRegistry: this.elementRegistry,
    });
    this.frameOps = new FrameOps({
      store: this.store,
      elementRegistry: this.elementRegistry,
      layerManager: this.layerManager,
      transaction: (operation) => this.transaction(operation),
      requestRender: () => this.requestRender(),
      setSelection: (ids) => this.getSelectTool()?.setSelection(ids),
      frameTitle: () => names().frame,
    });

    this.wrapper = createWrapper(container.getRootNode());
    applyBoardTheme(this.wrapper, this.theme);
    this.motion = new MotionSource(options.motion ?? 'system', this.wrapper);
    this.disposers.push(() => this.motion.dispose());
    this.noteEditor.setFocusReturnTarget(this.wrapper);
    this.canvasEl = createCanvas();
    this.paintStack = createPaintStack();
    this.domLayer = createDomLayer();
    this.domLayer.style.zIndex = '2147483647';

    this.wrapper.appendChild(this.canvasEl);
    this.wrapper.appendChild(this.paintStack);
    this.wrapper.appendChild(this.domLayer);
    this.container.appendChild(this.wrapper);
    this.disposers.push(() => this.wrapper.remove());
    this.contextLossGuard = new ContextLossGuard(this.wrapper, () => {
      this.background.invalidate();
      this.renderLoop.markAllLayersDirty();
      this.renderLoop.requestRender();
    });
    this.background.setCanvasWatcher(this.contextLossGuard.watch);
    this.activationController = new ActivationController({
      element: this.wrapper,
      camera: this.camera,
      store: this.store,
      resolveHtmlRouting: this.html.resolveRouting,
      isLayerVisible: (layerId: string) => this.layerManager.isLayerVisible(layerId),
      // Owner-side busy signal: the camera is gliding under pan inertia, or
      // this very gesture is the one that stopped the glide. Suppressing
      // both is what keeps "tap to stop a flick" from activating whatever
      // sits under the finger.
      isCameraBusy: () => this.inputHandler.isCameraCoasting(),
    });

    this._renderHooks = createRenderHooks();
    this.pluginStateManager = new PluginStateManager(() => this.suspendNotifications());
    this.pluginHost = new PluginHost({
      viewport: this,
      elementRegistry: this.elementRegistry,
      toolManager: this.toolManager,
      renderHooks: this._renderHooks,
      actionRegistry: this.actionRegistry,
      store: this.store,
      history: this.history,
      requestRender: () => this.renderLoop.requestRender(),
      pluginStateManager: this.pluginStateManager,
      getMinimap: () => this.minimap,
    });
    // Store listeners outlive plugin disposal so plugin removals still unbind arrows.
    const unsubStore: (() => void)[] = [];
    this.disposers.push(() => unsubStore.forEach((unsubscribe) => unsubscribe()));
    // Plugins dispose after the input handler releases them.
    this.disposers.push(() => this.pluginHost.disposePlugins());

    this.toolContext = {
      camera: this.camera,
      store: this.store,
      theme: this.theme,
      requestRender: () => this.requestRender(),
      requestOverlayRender: () => this.requestOverlayRender(),
      switchTool: (name: string) => this.toolManager.setTool(name, this.toolContext),
      setSelection: (ids: string[]) => this.getSelectTool()?.setSelection(ids),
      editElement: (id: string) => this.interactions.startEditingElement(id),
      fitNoteHeight: (id: string) => this.interactions.fitNoteHeight(id),
      isMotionReduced: () => this.motion.isReduced(),
      getStrings: () => this.strings.get(),
      setCursor: (cursor: string) => {
        this.wrapper.style.cursor = cursor;
      },
      activeLayerId: this.layerManager.activeLayerId,
      isLayerVisible: (id: string) => this.layerManager.isLayerVisible(id),
      isLayerLocked: (id: string) => this.layerManager.isLayerLocked(id),
      hasLayer: (id: string) => this.layerManager.getLayer(id) !== undefined,
      smartGuides: false,
      getVisibleRect: () =>
        this.camera.getVisibleRect(this.canvasEl.clientWidth, this.canvasEl.clientHeight),
      constraintService: this.constraintProxy,
      elementRegistry: this.elementRegistry,
      selectionColor: options.selectionColor,
      openLink: (id: string) =>
        this.interactions.openGestureLink(id, this.inputHandler.getLastPointerEvent()),
    };

    const acceptsPointer = (e: PointerEvent): boolean =>
      this.embeddedMode?.acceptsPointer(e.pointerType) ?? true;
    this.inputHandler = new InputHandler(this.wrapper, this.camera, {
      toolManager: this.toolManager,
      toolContext: this.toolContext,
      historyRecorder: this.historyRecorder,
      historyStack: this.history,
      fitToContent: () => this.fitToContent(),
      group: () => this.groupSelection(),
      ungroup: () => this.ungroupSelection(),
      toggleLock: () => this.toggleLockSelection(),
      rotate: (direction) => this.rotateSelection(direction),
      openContextMenu: (screenPos, world) => {
        this.getSelectTool()?.selectAtPoint(world, this.toolContext);
        this.openContextMenu(screenPos);
      },
      shortcuts: options.shortcuts,
      getCenteredWorld: () => this.centeredPosition({ w: 0, h: 0 }),
      clipboardHost: {
        elementRegistry: this.elementRegistry,
        onPaste: options.onPaste,
        claimsFile: (f, k) => this.inserter.claimsFile(f, k),
        insertElements: (els, a) => this.inserter.insertElements(els, a),
        insertFiles: (f, a, k) => this.inserter.insertFiles(f, a, k),
        insertText: (t, a, l) => this.inserter.insertText(t, a, l),
      },
      panInertia: options.panInertia,
      isMotionReduced: () => this.motion.isReduced(),
      isOnSelectionHandle: (x, y) => this.interactions.isOnSelectionHandle(x, y),
      actions: this.actionRegistry,
      embeddedWheel: options.embedded,
      wheel: options.wheel,
      onWheelPassThrough: (e) => {
        for (const listener of [...this.wheelPassThroughListeners]) listener(e);
      },
      acceptsPointer,
      onToolGestureChange: () => this.actionRegistry.notifyStateChange(),
      onBoardPaste: () => this.features.boardPasted(),
      isKeyboardNavigationBlocked: () =>
        this.presentation.getState().active || this.features.hasOpenOverlay(),
      openKeyboardContextMenu: (p) => this.openContextMenu(p, { focus: true }),
    });
    this.disposers.push(() => this.inputHandler.destroy());
    this.inserter = new ContentInserter({
      store: this.store,
      elementRegistry: this.elementRegistry,
      getActiveLayerId: () => this.layerManager.activeLayerId,
      getTextStyle: () => textToolStyle(this.toolManager.getTool('text')),
      insertElements: (els, a) => this.inputHandler.insertElements(els, a),
      insertWhenIdle: (run) => this.insertQueue.insertWhenIdle(run),
      transaction: (run) => this.transaction(run),
      switchToSelect: () => {
        if (this.toolManager.activeTool?.name !== 'select') this.toolContext.switchTool?.('select');
      },
      setSelection: (ids) => this.getSelectTool()?.setSelection(ids),
      requestRender: () => this.requestRender(),
      isBusy: () =>
        this.destroyed || this.inputHandler.isToolGestureActive || this.transactionDepth > 0,
      assets: options.assets,
      onImageError: reportImageError,
    });
    this.links = new LinkController({
      store: this.store,
      layerManager: this.layerManager,
      elementRegistry: this.elementRegistry,
      camera: this.camera,
      container: this.container,
      wrapper: this.wrapper,
      onOpenLink: this.onOpenLink,
      getTheme: () => this.theme,
      getCanvasSize: () => this.getCanvasSize(),
      stopCameraMotion: () => this.inputHandler.stopPanInertia(),
      closeContextMenu: () => this.contextMenu?.close(),
      selectElement: (id) => {
        if (this.toolManager.activeTool?.name !== 'select') this.toolContext.switchTool?.('select');
        this.getSelectTool()?.setSelection([id]);
      },
      transaction: (run) => this.transaction(run),
      requestRender: () => this.requestRender(),
      reducedMotion: () => this.motion.isReduced(),
      linkPlaceholder: () => this.strings.get().editor.linkPlaceholder,
    });
    const coreActions = [
      ...createLinkActions({
        setLink: (ids, link) => this.setLink(ids, link),
        openLink: (id) => this.links.open(id, null),
        promptLink: (ids, initial, label) => this.links.prompt(ids, initial, label),
        labels: () => this.actionRegistry.labels(),
      }),
      createEditTextAction({
        store: this.store,
        layerManager: this.layerManager,
        elementRegistry: this.elementRegistry,
        editBoundText: (id) => this.interactions.editBoundText(id),
        startEditingElement: (id) => this.interactions.startEditingElement(id),
      }),
      ...createArrangeActions({
        align: (edge) => this.alignSelection(edge),
        distribute: (axis) => this.distributeSelection(axis),
        canAlign: () => this.selectionOps.canAlign(),
        canDistribute: () => this.selectionOps.canDistribute(),
        flip: (axis) => this.flipSelection(axis),
        canFlip: () => this.selectionOps.canFlip(),
      }),
    ];
    this.disposers.push(() => this.links.closePrompt());
    if (options.embedded) {
      // After InputHandler, whose touch-action: none this overrides.
      const embeddedMode = new EmbeddedMode({
        wrapper: this.wrapper,
        isMenuOpen: () => this.contextMenu?.isOpen() ?? false,
        onDisengage: () => this.inputHandler.cancelTouchGestures(),
      });
      this.embeddedMode = embeddedMode;
      this.disposers.push(() => embeddedMode.destroy());
    }
    this.disposers.push(() => this.wheelPassThroughListeners.clear());

    if (options.contextMenu !== false) {
      this.contextMenu = new ContextMenu({
        onCommand: (id) => {
          this.actionRegistry.run(id, { source: 'menu' });
        },
        board: this.wrapper,
        onReturnFocus: () => this.wrapper.focus({ preventScroll: true }),
        getTheme: () => this.theme,
        onThemeChange: (listener) => this.themes.onChange(listener),
      });
    }
    this.disposers.push(
      () => this.contextMenu?.dispose(),
      this.toolManager.onChange(() => this.contextMenu?.close()),
      // The recorder detaches before plugins dispose so their teardown is not recorded.
      unsubRecorderEnd,
      () => this.historyRecorder.destroy(),
      () => this.insertQueue.destroy(),
      this.strings.onChange((strings) => {
        this.contextMenu?.dismiss();
        this.links.closePrompt();
        this.noteEditor.refreshStrings();
        this.renderer.setStrings(strings);
        this.renderLoop.markAllLayersDirty();
        this.requestRender();
      }),
    );

    this.features = createFeatureHost({
      viewport: this,
      container: this.container,
      wrapper: this.wrapper,
      actions: this.actionRegistry,
      strings: this.strings,
      onLocalSelectionChange: (l) => this.selectionTracker.onLocalChange(l),
      isGestureActive: () => this.inputHandler.isToolGestureActive,
      getBindings: () => this.inputHandler.shortcuts.getBindings(),
      matchShortcut: (event) => this.inputHandler.matchShortcut(event),
      stopCameraMotion: () => this.inputHandler.stopPanInertia(),
      isMotionReduced: () => this.motion.isReduced(),
      closeContextMenu: () => this.contextMenu?.close(),
      hasContextMenu: () => this.contextMenu !== null,
      selectionColor: () => options.selectionColor ?? this.theme.tokens.selection,
      clearSelection: () => this.getSelectTool()?.setSelection([]),
      isMac,
      getExtraBounds: () => this.pluginHost.getExtraBounds(),
      hasViewportOverlay: () =>
        (this.contextMenu?.isOpen() ?? false) || this.interactMode.isInteracting(),
      setPresentation: (api) => {
        this.presentationApi = api;
      },
      setPalette: (palette, help) => {
        this.commandPalette = palette;
        this.shortcutsHelpDialog = help;
      },
      setMinimap: (minimap) => {
        this.minimap = minimap;
      },
    });
    try {
      this.pluginHost.configurePlugins([
        coreActionsPlugin(coreActions),
        boardA11yFeature(options.a11y),
        ...(options.plugins ?? []),
      ]);
    } catch (error) {
      this.destroy();
      throw error;
    }

    this.domNodeManager = new DomNodeManager({
      domLayer: this.paintStack,
      onEditRequest: (id) => this.interactions.startEditingElement(id),
      isEditingElement: (id) =>
        this.noteEditor.isEditing && this.noteEditor.editingElementId === id,
      getVersion: (id) => this.store.getVersion(id),
      isInteracting: (id) => this.interactMode.interactingId === id,
      htmlPlaceholders: !options.onHtmlElementMount,
      htmlPlaceholder: (t) => htmlPlaceholderText(this.strings.get().editor, t),
      acceptsPointer,
      containerFill: (element) => {
        const containerId = getBoundTextContainerId(element);
        const container = containerId ? this.store.getById(containerId) : undefined;
        return container?.type === 'shape' && container.fillColor !== 'none'
          ? container.fillColor
          : null;
      },
    });
    this.domNodeManager.setTheme(this.theme);
    this.domNodeManager.setCameraTransform(this.camera.toCSSTransform());
    this.disposers.push(() => this.domNodeManager.clearDomNodes());

    this.interactMode = new InteractMode({
      getNode: (id) => this.domNodeManager.getNode(id),
      isInteractive: (id) => this.isLiveHtml(id),
    });
    this.disposers.push(() => this.interactMode.destroy());

    this.marginViewport = new MarginViewport(options.panBufferMargin ?? 256);
    this.marginViewport.setViewport(
      this.canvasEl.clientWidth || 800,
      this.canvasEl.clientHeight || 600,
      typeof devicePixelRatio !== 'undefined' ? devicePixelRatio : 1,
    );
    this.layerCache = new LayerCache(this.marginViewport, this.contextLossGuard.watch);
    this.hybridSurface = new HybridRenderSurface(this.paintStack, this.contextLossGuard.watch);
    this.disposers.push(
      () => this.background.dispose(),
      () => this.layerCache.clear(),
      () => this.hybridSurface.clear(),
    );

    this.renderLoop = new RenderLoop({
      canvasEl: this.canvasEl,
      camera: this.camera,
      background: this.background,
      store: this.store,
      renderer: this.renderer,
      toolManager: this.toolManager,
      layerManager: this.layerManager,
      domNodeManager: this.domNodeManager,
      layerCache: this.layerCache,
      marginViewport: this.marginViewport,
      hybridSurface: this.hybridSurface,
      hooks: this._renderHooks,
      onFullFrame: () => this.contextLossGuard.frameComplete(),
    });
    this.renderLoop.setTheme(this.theme);
    this.disposers.push(this.contextLossGuard.watch(this.canvasEl, () => undefined));
    this.disposers.push(() => this.contextLossGuard.dispose());
    this.disposers.push(
      () => this.renderLoop.stop(),
      this.html.painters.onChange(() => this.html.onRegistryChanged()),
    );

    this.disposers.push(
      this.camera.onChange(() => {
        this.applyCameraTransform();
        this.noteEditor.updateToolbarPosition();
        this.contextMenu?.close();
        this.requestRender();
      }),
    );
    unsubStore.push(
      ...bindStoreListeners({
        store: this.store,
        elementRegistry: this.elementRegistry,
        domNodeManager: this.domNodeManager,
        html: this.html,
        renderLoop: this.renderLoop,
        selectionTracker: this.selectionTracker,
        requestRender: () => this.requestRender(),
        stopInteractingIfLive: () => this.stopInteractingIfLive(),
      }),
    );

    this.disposers.push(
      this.layerManager.on('change', () => {
        setElbowVisibleLayers(this.store, (id) => this.layerManager.isLayerVisible(id));
        this.toolContext.activeLayerId = this.layerManager.activeLayerId;
        // Snapshot loads replace layers without per-layer remove events, so prune on every change.
        this.layerCache.retain((id) => id.startsWith('\u0000') || !!this.layerManager.getLayer(id));
        this.renderLoop.markAllLayersDirty();
        this.requestRender();
      }),
    );

    this.interactions = new ViewportInteractions({
      store: this.store,
      camera: this.camera,
      wrapper: this.wrapper,
      domLayer: this.domLayer,
      renderLoop: this.renderLoop,
      domNodeManager: this.domNodeManager,
      noteEditor: this.noteEditor,
      interactMode: this.interactMode,
      recorder: this.historyRecorder,
      toolContext: this.toolContext,
      requestRender: () => this.requestRender(),
      dropHandler: this.dropHandler,
      insertText: (text, anchor, link) => this.inserter.insertText(text, anchor, link),
      insertFiles: (files, anchor, kind) => this.inserter.insertFiles(files, anchor, kind),
      insertWhenIdle: (run) => this.insertQueue.insertWhenIdle(run),
      acceptsPointer,
      isMac,
      activeToolName: () => this.toolManager.activeTool?.name ?? null,
      openLink: (id, e) => this.links.open(id, e),
      getSelectedIds: () => this.getSelectedIds(),
    });
    // Editing commits while the recorder and store listeners are still attached.
    this.disposers.push(
      () => {
        this.noteEditor.destroy(this.store);
      },
      () => {
        this.activationController.dispose();
        this.html.clearDiagnosticListeners();
        this.resizeListeners.clear();
      },
    );
    this.disposers.push(() => this.links.disposeAnimator());

    try {
      this.pluginHost.startPlugins();
      this.pluginHost.validateRequiredCapabilities(options.requiredCapabilities);
    } catch (error) {
      this.destroy();
      throw error;
    }

    const emitStateChange = () =>
      notifyEach(this.stateChangeListeners, 'onStateChange listener failed');
    this.disposers.push(
      this.store.onChange(emitStateChange),
      this.camera.onChange(emitStateChange),
      this.layerManager.on('change', emitStateChange),
      this.pluginHost.onChange(emitStateChange),
      () => this.stateChangeListeners.clear(),
      bindActionState({
        actions: this.actionRegistry,
        store: this.store,
        history: this.history,
        toolManager: this.toolManager,
        layerManager: this.layerManager,
        onSelectionChange: (l) => this.selectionTracker.onChange(l),
        onThemeChange: (l) => this.themes.onChange(l),
      }),
    );

    for (const tool of options.tools ?? []) this.toolManager.register(tool);
    if (!this.toolManager.activeTool && this.toolManager.getTool('select')) {
      this.toolManager.setTool('select', this.toolContext);
    }

    this.disposers.push(
      bindWrapperEvents({
        wrapper: this.wrapper,
        handlers: this.interactions,
        embedded: Boolean(options.embedded),
      }),
    );
    this.observeResize();
    this.disposers.push(watchPixelDensity(() => this.syncCanvasSize()));
    this.syncCanvasSize();
    this.renderLoop.start();
  }

  get ctx(): CanvasRenderingContext2D | null {
    return this.canvasEl.getContext('2d');
  }

  get plugins(): PluginStateManager {
    return this.pluginStateManager;
  }

  get renderHooks(): RenderHooks {
    return this._renderHooks;
  }

  getService<T>(key: ServiceKey<T>): T | undefined {
    return this.pluginHost.getService(key);
  }

  /** Mutations in the window arrive as one `batch` event, unrecorded in history and without origin. */
  suspendNotifications(): NotificationController {
    return this.pluginHost.suspendNotifications();
  }

  get snapToGrid(): boolean {
    return this._snapToGrid;
  }

  setSnapToGrid(enabled: boolean): void {
    this._snapToGrid = enabled;
    this.constraintProxy.setActive(enabled);
  }

  get smartGuides(): boolean {
    return this._smartGuides;
  }

  setSmartGuides(enabled: boolean): void {
    this._smartGuides = enabled;
    this.toolContext.smartGuides = enabled;
  }

  fitToContent(padding = 40): void {
    if (this.wrapper.clientWidth === 0 || this.wrapper.clientHeight === 0) return;
    const visibleElements = this.store
      .getAll()
      .filter((el) => this.layerManager.isLayerVisible(el.layerId));
    const bbox = getElementsBoundingBox(visibleElements, this.elementRegistry);
    if (!bbox) return;
    this.camera.fitToContent(bbox, this.wrapper.clientWidth, this.wrapper.clientHeight, padding);
  }

  /** World-space rectangle currently visible through the canvas. */
  getVisibleRect(): Bounds {
    return this.camera.getVisibleRect(this.canvasEl.clientWidth, this.canvasEl.clientHeight);
  }

  /**
   * Topmost element at a world point, using the same geometry selection uses
   * (rotation-aware, grid excluded, real stroke/line hit paths).
   *
   * `match` participates in the topmost-first walk rather than filtering the
   * result, so a non-matching element on top does not swallow the hit.
   * Invisible layers are never returned, in any mode.
   */
  getElementAt(world: Point, options?: HitTestOptions): CanvasElement | null {
    const ctx =
      options?.respectLayerLock === false
        ? { ...this.toolContext, isLayerLocked: () => false }
        : this.toolContext;
    return hitTest(world, ctx, options?.match);
  }

  /**
   * Size in CSS pixels of the canvas that `getVisibleRect()` measures.
   * Exposed because `canvasEl` is private: consumers can only reach the
   * wrapper (via `domLayer.parentElement`), so without this accessor the
   * canonical size behind `getVisibleRect()` is unreachable and callers
   * resort to `getVisibleRect().w * camera.zoom`. Capture and restore must
   * measure the same element or saved views do not round-trip.
   */
  getCanvasSize(): { w: number; h: number } {
    return { w: this.canvasEl.clientWidth, h: this.canvasEl.clientHeight };
  }

  /** Centers the camera on a world point without changing zoom. */
  centerCameraAt(world: Point): void {
    const z = this.camera.zoom;
    this.camera.moveTo(
      this.canvasEl.clientWidth / 2 - world.x * z,
      this.canvasEl.clientHeight / 2 - world.y * z,
    );
  }

  /**
   * Notifies after the host container resizes (ResizeObserver-driven). A resize
   * changes the visible world rect without a camera event; overlays such as the
   * minimap subscribe to stay current. Returns an idempotent unsubscribe.
   */
  onResize(listener: () => void): () => void {
    this.resizeListeners.add(listener);
    return () => this.resizeListeners.delete(listener);
  }

  /** Sets the board theme. */
  setTheme(theme: Theme): void {
    if (this.destroyed) return;
    this.themes.set(theme);
  }

  /** Returns the active, resolved board theme. */
  getTheme(): ResolvedTheme {
    return this.theme;
  }

  /** Fires after the viewport resolves to a different theme. */
  onThemeChange(listener: (theme: ResolvedTheme) => void): () => void {
    return this.destroyed ? noop : this.themes.onChange(listener);
  }

  /** What was last passed to setTheme, or the constructor option. */
  getThemeSpec(): Theme {
    return this.themes.spec;
  }

  /** Fires on every setTheme, including light to system on a light OS. */
  onThemeSpecChange(listener: (theme: Theme) => void): () => void {
    return this.themes.onSpecChange(listener);
  }

  /** Replaces the host strings table (not a merge); open menus and dialogs close. */
  setStrings(strings?: BoardStringsInput): void {
    if (!this.destroyed) this.strings.set(strings);
  }

  /** The resolved table. */
  getStrings(): BoardStrings {
    return this.strings.get();
  }

  /** Fires once per setStrings. */
  onStringsChange(listener: (strings: BoardStrings) => void): () => void {
    return this.destroyed ? noop : this.strings.onChange(listener);
  }

  /** An `extra` entry filled with `values`; `fallback`, then `key`, when the table has none. */
  string(key: string, values?: StringValues, fallback?: StringEntry): string {
    return formatString(own(this.strings.get().extra, key) ?? fallback ?? key, values ?? {});
  }

  /** Sets the motion preference; `'system'` follows prefers-reduced-motion. */
  setMotion(motion: MotionSetting): void {
    this.motion.set(motion);
  }

  /** What was last passed to setMotion, or the constructor option. */
  getMotion(): MotionSetting {
    return this.motion.setting;
  }

  /** True when core skips animations. */
  isMotionReduced(): boolean {
    return this.motion.isReduced();
  }

  /** Fires when isMotionReduced() changes. */
  onMotionChange(listener: (reduced: boolean) => void): () => void {
    return this.motion.onChange(listener);
  }

  /** Speaks `message` through the board's live region; does nothing with `a11y: { announce: false }`. */
  announce(message: string): void {
    this.features.announce(message, 'host');
  }

  /** Focus inside `element` counts as inside the viewport for shortcuts. Returns a disposer. */
  addKeyboardScope(element: HTMLElement): () => void {
    return this.inputHandler.addKeyboardScope(element);
  }

  requestRender(): void {
    this.renderLoop.requestRender();
  }

  /**
   * Repaints only the overlay stratum (tool overlay, registered overlays, `overlay` hooks) on the
   * next frame. Use `requestRender` for anything that changes elements, layers, the camera or
   * other hooks.
   */
  requestOverlayRender(): void {
    this.renderLoop.requestOverlayRender();
  }

  /**
   * Registers a world-space overlay drawn on every frame, regardless of the
   * active tool — the surface for remote presence visuals such as laser
   * trails, cursors, pings, and shared rulers. Overlays draw above elements
   * and DOM content, beneath the active tool's own `renderOverlay`, and never
   * touch elements, history, or persisted state. Returns an idempotent
   * unsubscribe that also erases the overlay's last frame.
   */
  registerOverlay(draw: OverlayRenderer): () => void {
    return registerOverlayHook(this._renderHooks, draw, () => this.requestOverlayRender());
  }

  exportState(): CanvasState {
    return exportCanvasState(
      this.store.snapshot(),
      this.camera,
      this.layerManager.snapshot(),
      this.layerManager.activeLayerId,
      this.pluginStateManager.exportState(),
      this.elementRegistry,
    );
  }

  exportJSON(): string {
    return JSON.stringify(this.exportState());
  }

  /**
   * Export inputs for this viewport. An explicitly passed `htmlPainters` REPLACES the viewport's
   * registry; `expectedCanvasTypes` is always UNIONED with the resolved registry's declarations.
   */
  exportDefaults(): ExportDefaults {
    return {
      store: this.store,
      layerManager: this.layerManager,
      options: <T extends ExportImageOptions | ExportSvgOptions | ExportPdfOptions>(
        options?: T,
      ): T =>
        completeExportOptions(options, {
          htmlPainters: this.html.painters,
          elementRegistry: this.elementRegistry,
          renderHooks: this._renderHooks,
          theme: this.theme,
        }),
    };
  }

  loadState(state: ImportableCanvasState): void {
    loadViewportState(state, {
      elementRegistry: this.elementRegistry,
      store: this.store,
      layerManager: this.layerManager,
      camera: this.camera,
      history: this.history,
      historyRecorder: this.historyRecorder,
      pluginStateManager: this.pluginStateManager,
      noteEditor: this.noteEditor,
      domNodeManager: this.domNodeManager,
      html: this.html,
      flushPendingHistory: () => this.inputHandler.flushPendingHistory(),
      suspendNotifications: () => this.suspendNotifications(),
      onHtmlElementMount: this.onHtmlElementMount,
    });
  }

  loadJSON(json: string): void {
    this.loadState(parseState(json, this.elementRegistry));
  }

  setTool(name: string): void {
    if (!this.toolManager.getTool(name)) {
      console.warn(`[fieldnotes] setTool: no tool registered as "${name}"`);
      return;
    }
    this.toolManager.setTool(name, this.toolContext);
  }

  get actions(): ActionsApi {
    return this.actionRegistry;
  }

  private currentActionContext(): ActionContext {
    return {
      viewport: this,
      store: this.store,
      selectedIds: this.getSelectedIds(),
    };
  }

  get shortcuts(): ShortcutsApi {
    return this.inputHandler.shortcuts;
  }

  /** Presentation controls for this viewport. */
  get presentation(): PresentationApi {
    return this.presentationApi ?? INERT_PRESENTATION;
  }

  /** Command palette controls for this viewport. */
  get palette(): PaletteApi {
    return this.commandPalette ?? INERT_PALETTE;
  }

  /** Shortcuts help controls for this viewport. */
  get shortcutsHelp(): ShortcutsHelpApi {
    return this.shortcutsHelpDialog ?? INERT_SHORTCUTS_HELP;
  }

  /**
   * Groups synchronous local store and layer mutations into one undo step.
   * Joins any open transaction (a nested call or a live tool gesture); a pending
   * keyboard nudge is committed first. If the callback throws, mutations
   * already applied remain undoable and the original error is rethrown.
   */
  transaction<T>(operation: () => T): T {
    if (this.transactionDepth === 0) this.inputHandler.flushPendingHistory();
    this.transactionDepth += 1;
    try {
      return this.historyRecorder.run(operation);
    } finally {
      this.transactionDepth -= 1;
    }
  }

  /** Removes existing elements as one undoable operation and returns the number removed. */
  removeElements(ids: Iterable<string>): number {
    const closure = getHierarchyClosure([...ids], this.store);
    if (closure.elements.length === 0) return 0;
    this.transaction(() => {
      for (const element of [...closure.elements].reverse()) this.store.remove(element.id);
    });
    this.requestRender();
    return closure.elements.length;
  }

  /** Sets an element's direct parent, or clears its parent when passed null. */
  setParent(childId: string, parentId: string | null): void {
    this.frameOps.setParent(childId, parentId);
  }

  /** Creates a frame around selected root subtrees and returns its id. */
  frameSelection(
    ids: readonly string[],
    options?: { readonly title?: string; readonly color?: string; readonly padding?: number },
  ): string {
    return this.frameOps.frameSelection(ids, options);
  }

  /** Adds selected root subtrees as children of an existing frame. */
  addToFrame(frameId: string, ids: readonly string[]): void {
    this.frameOps.addToFrame(frameId, ids);
  }

  /** Removes selected direct children from an existing frame. */
  removeFromFrame(frameId: string, ids: readonly string[]): void {
    this.frameOps.removeFromFrame(frameId, ids);
  }

  /** Removes a frame while preserving its direct children as roots. */
  dissolveFrame(frameId: string): void {
    this.frameOps.dissolveFrame(frameId);
  }

  undo(): boolean {
    this.inputHandler.flushPendingHistory();
    this.historyRecorder.pause();
    const result = this.history.undo(this.store);
    this.historyRecorder.resume();
    if (result) this.requestRender();
    return result;
  }

  redo(): boolean {
    this.inputHandler.flushPendingHistory();
    this.historyRecorder.pause();
    const result = this.history.redo(this.store);
    this.historyRecorder.resume();
    if (result) this.requestRender();
    return result;
  }

  addImage(src: string, position: { x: number; y: number }, size = { w: 300, h: 200 }): string {
    return this.inserter.addImage(src, position, size);
  }

  addHtmlElement(
    dom: HTMLElement,
    position: { x: number; y: number },
    size = { w: 200, h: 150 },
    opts?: {
      htmlType?: string;
      data?: Record<string, unknown>;
      /** Host-owned element: excluded from exported state and never sent to the sync hub. */
      transient?: boolean;
      /** Non-'local' origin marks the add as external: no undo step, tagged for observers. */
      origin?: string;
      /** Controls take clicks; padding selects and moves. Persisted and synced. */
      interactive?: boolean;
    },
  ): string {
    const layerId = this.layerManager.activeLayerId;
    return this.html.add(dom, position, size, opts, layerId, (run) => this.transaction(run));
  }

  addShape(opts: AddShapeOptions = {}): string {
    return this.inserter.addShape(opts, (size) => this.centeredPosition(size));
  }

  /** Inserts copies of `elements` with new ids on the active layer as one undo step; resolves to the root ids. */
  insertElements(
    elements: readonly CanvasElement[],
    options?: InsertElementsOptions,
  ): Promise<string[]> {
    return this.inserter.insertTemplate(elements, options);
  }

  /** Builds `skeletons`, then inserts them as `insertElements` does. */
  async createElements(skeletons: readonly ElementSkeleton[], options?: InsertElementsOptions) {
    const built = buildElements(skeletons, {
      registry: this.elementRegistry,
      strings: this.strings.get(),
    });
    return this.inserter.insertTemplate(built, options);
  }

  getBoundText(containerId: string) {
    const container = this.store.getById(containerId);
    return container ? getBoundText(container, this.store) : undefined;
  }

  setBoundText(containerId: string, html: string): string | undefined {
    return writeBoundText(containerId, html, {
      store: this.store,
      registry: this.elementRegistry,
      isLayerLocked: (layerId) => this.layerManager.isLayerLocked(layerId),
      transaction: (run) => this.transaction(run),
      requestRender: () => this.requestRender(),
    });
  }

  editBoundText(containerId: string): boolean {
    return this.interactions.editBoundText(containerId);
  }

  private centeredPosition(size: { w: number; h: number }): { x: number; y: number } {
    const c = this.camera.screenToWorld({
      x: this.wrapper.clientWidth / 2,
      y: this.wrapper.clientHeight / 2,
    });
    return { x: c.x - size.w / 2, y: c.y - size.h / 2 };
  }

  removeLayer(id: string): void {
    this.transaction(() => this.layerManager.removeLayer(id));
  }

  registerHtmlRenderer(htmlType: string, factory: (el: HtmlElement) => HTMLElement): void {
    this.html.registerRenderer(htmlType, factory);
  }

  updateHtmlElement(id: string, newContent: HTMLElement): void {
    this.html.updateContent(id, newContent);
  }

  /**
   * Declares htmlTypes that route to canvas painters even before a painter for
   * them registers, so the element renderer never treats them as DOM-backed
   * (avoiding a DOM-mount flash while a host is still loading its painter).
   * Returns an idempotent release; each `expect` call is independently reference
   * counted by the registry.
   */
  expectCanvasHtmlTypes(htmlTypes: Iterable<string>): () => void {
    return this.html.painters.expect(htmlTypes);
  }

  /**
   * Direct access to the viewport's live html-painter registry — the same
   * instance the viewport itself uses to route canvas-backed html elements.
   * Beyond `register`/`expectCanvasHtmlTypes` (already exposed above), this
   * hands out `getActivePainter`, `canvasTypes`, `onChange`, and `version`,
   * so a surface such as the minimap that needs to read routing state or
   * react to registry changes can do so without the viewport re-deriving or
   * proxying each capability individually.
   */
  getHtmlPainters(): HtmlPainterRegistry {
    return this.html.painters;
  }

  /**
   * Registers the canvas painter for `htmlType`. Later registrations for the
   * same type shadow earlier ones (LIFO); unregistering restores the previous
   * entry. Existing elements of this type reconcile synchronously — DOM nodes
   * detach and the render loop repaints on the next frame.
   */
  registerHtmlPainter(htmlType: string, painter: HtmlPainter): () => void {
    return this.html.painters.register(htmlType, painter);
  }

  /**
   * Subscribes to diagnostics emitted while painting canvas-routed html
   * elements (missing painter, painter threw, degenerate size). Deduped per
   * element/target/kind against the current registry and element versions, so
   * a fail -> repair -> fail-again sequence reports twice rather than being
   * suppressed forever. Returns an idempotent unsubscribe.
   */
  onHtmlPaintDiagnostic(listener: (d: HtmlPaintDiagnostic) => void): () => void {
    return this.html.onDiagnostic(listener);
  }

  /**
   * Enables (or replaces, or with `null` disables) pointer activation of
   * canvas-painted elements — the bridge for elements that are drawn rather than
   * mounted and so cannot receive DOM events. **Default off**, so every existing
   * consumer behaves identically.
   *
   * The controller is a passive observer: listeners are `{ passive: true }` and
   * it never calls `preventDefault`, `stopPropagation`, or takes pointer capture.
   * Changing or disabling activation resets all active and pending gestures.
   * Throws `RangeError` for a non-finite/negative `slopPx` or a non-positive
   * `doubleDelayMs`, leaving any existing activation untouched.
   *
   * The returned disposer clears **only its own generation**, so a stale
   * Strict-Mode cleanup cannot tear down a newer registration.
   */
  setActivation(options: ActivationOptions | null): () => void {
    return this.activationController.set(options);
  }

  /**
   * Subscribes to element activations. Persistent and independent of
   * `setActivation`: subscribing before activation is enabled, or across a
   * replacement, keeps working. Emission iterates a snapshot with per-listener
   * try/catch. Returns an idempotent unsubscribe.
   */
  onElementActivate(listener: (e: ElementActivationEvent) => void): () => void {
    return this.activationController.onActivate(listener);
  }

  private isLiveHtml(id: string): boolean {
    const el = this.store.getById(id);
    return el?.type === 'html' && el.interactive === true;
  }

  /** A live element never stays in InteractMode; its controls already take input. */
  private stopInteractingIfLive(): void {
    const id = this.interactMode.interactingId;
    if (id !== null && this.isLiveHtml(id)) this.interactMode.stopInteracting();
  }

  private getSelectTool(): SelectTool | undefined {
    return this.toolManager.getTool<SelectTool>('select');
  }

  /**
   * getSelectedIds() and the onSelectionChange emitter never surface stale ids:
   * once the enclosing history transaction completes, both reflect
   * the current selection.
   */
  getSelectedIds(): string[] {
    return this.getSelectTool()?.selectedIds ?? EMPTY_IDS;
  }

  /** Ignored while a pointer gesture is active on any tool. */
  setSelection(ids: readonly string[]): void {
    const tool = this.getSelectTool();
    if (!tool || this.inputHandler.isToolGestureActive) return;
    const selectable = selectableIds(ids, this.toolContext);
    if (this.toolManager.activeTool !== tool && selectable.length > 0) this.setTool('select');
    if (this.toolManager.activeTool === tool) tool.setSelection(selectable);
  }

  /** Ignored while a pointer gesture is active on any tool. */
  clearSelection(): void {
    if (!this.inputHandler.isToolGestureActive) this.getSelectTool()?.setSelection([]);
  }

  /** Returns whether the action ran. */
  runAction(action: string): boolean {
    return this.actionRegistry.run(action, { source: 'api' });
  }

  canPaste(): boolean {
    return this.inputHandler.hasClipboard();
  }

  openContextMenu(screenPos: Point, options?: { focus?: boolean }): boolean {
    if (!this.contextMenu) return false;
    const items = buildContextMenuItems(this.actionRegistry);
    if (items.length > 0) this.contextMenu.open(items, screenPos, options);
    return items.length > 0;
  }

  /**
   * Persistent, viewport-owned selection-change emitter. Subscribing works
   * regardless of whether a select tool is registered yet; it forwards
   * events from whichever select tool is currently attached via
   * `toolManager.onRegister`. Never delivers stale ids once the enclosing
   * history transaction completes.
   */
  onSelectionChange(listener: () => void): () => void {
    return this.selectionTracker.onChange(listener);
  }

  getSelectionStyle(): ElementStyle | null {
    return this.selectionOps.getStyle();
  }

  /**
   * Unlike `getSelectionStyle()` — which returns `{}` for a style-less
   * selection — this returns `null` when no style field is applicable.
   */
  getSelectionStyleDetails(): SelectionStyleDetails | null {
    return this.selectionOps.getStyleDetails();
  }

  /** Style keys the selected elements' types can take, including ones no element has set. */
  getSelectionStyleSupport(): readonly (keyof ElementStyle)[] {
    return this.selectionOps.getStyleSupport();
  }

  applyStyleToSelection(style: ElementStyle): void {
    this.transaction(() => this.selectionOps.applyStyle(style));
  }

  groupSelection(): void {
    this.transaction(() => this.selectionOps.group());
  }

  ungroupSelection(): void {
    this.transaction(() => this.selectionOps.ungroup());
  }

  toggleLockSelection(): void {
    this.transaction(() => this.selectionOps.toggleLock());
  }

  alignSelection(edge: AlignEdge): void {
    this.transaction(() => this.selectionOps.align(edge));
  }

  distributeSelection(axis: DistributeAxis): void {
    this.transaction(() => this.selectionOps.distribute(axis));
  }

  rotateSelection(direction: RotateDirection): void {
    this.transaction(() => this.selectionOps.rotateSelection(direction));
  }

  flipSelection(axis: FlipAxis): void {
    this.transaction(() => this.selectionOps.flip(axis));
  }

  /** Clears authored elbow route axes and returns whether an arrow changed. */
  resetArrowRoute(id: string): boolean {
    const arrow = this.store.getById(id);
    if (arrow?.type !== 'arrow' || !arrow.fixedSegments?.length) return false;
    this.transaction(() => this.store.update(id, { fixedSegments: undefined }));
    this.requestRender();
    return true;
  }

  /** Sets or clears (null) the link on every id as one undo step; throws before mutating. */
  setLink(ids: readonly string[], link: string | null): void {
    this.links.setLink(ids, link);
  }

  getRenderStats(): RenderStatsSnapshot {
    return this.renderLoop.getStats();
  }

  logPerformance(intervalMs = 2000): () => void {
    return logRenderStats(() => this.getRenderStats(), intervalMs);
  }

  /** Engages or disengages an embedded board; a no-op when not embedded or after `destroy()`. */
  setEmbeddedEngaged(engaged: boolean): void {
    this.embeddedMode?.setEngaged(engaged);
  }

  /** Whether an embedded board takes touch input; always `true` when not embedded. */
  isEmbeddedEngaged(): boolean {
    return this.embeddedMode?.isEngaged() ?? true;
  }

  /** Notifies on each engaged-state change, including Escape; never fires when not embedded. */
  onEmbeddedEngagedChange(listener: (engaged: boolean) => void): () => void {
    return this.embeddedMode?.onChange(listener) ?? noop;
  }

  /** Notifies for each plain wheel an embedded board leaves to the page; never fires otherwise. */
  onWheelPassThrough(listener: (e: WheelEvent) => void): () => void {
    this.wheelPassThroughListeners.add(listener);
    return () => this.wheelPassThroughListeners.delete(listener);
  }

  /** Fires synchronously after any change `exportState()` would reflect; returns a disposer. */
  onStateChange(listener: () => void): () => void {
    this.stateChangeListeners.add(listener);
    return () => this.stateChangeListeners.delete(listener);
  }

  /** Called once, after every disposer including plugin disposal. Not called when added after destroy. */
  onDestroy(listener: () => void): () => void {
    if (!this.destroyed) this.destroyListeners.add(listener);
    return () => this.destroyListeners.delete(listener);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const dispose of this.disposers.splice(0).reverse()) dispose();
    for (const listener of this.destroyListeners) {
      try {
        listener();
      } catch (error) {
        reportFailure(error, 'onDestroy listener failed');
      }
    }
    this.destroyListeners.clear();
  }

  private get theme(): ResolvedTheme {
    return this.themes.resolved;
  }

  private applyTheme(theme: ResolvedTheme): void {
    applyBoardTheme(this.wrapper, theme);
    this.background.setTheme(theme);
    this.renderer.setTheme(theme);
    this.toolContext.theme = theme;
    this.renderLoop.setTheme(theme);
    this.domNodeManager.setTheme(theme);
    this.noteEditor.setTheme(theme);
    this.renderLoop.markAllLayersDirty();
    this.requestRender();
  }

  stopInteracting(): void {
    this.interactMode.stopInteracting();
  }

  private applyCameraTransform(): void {
    const transform = this.camera.toCSSTransform();
    this.domLayer.style.transform = transform;
    this.domNodeManager.setCameraTransform(transform);
  }

  private syncCanvasSize(): void {
    const dpr = typeof devicePixelRatio !== 'undefined' ? devicePixelRatio : 1;
    this.renderLoop.setCanvasSize(
      this.container.clientWidth * dpr,
      this.container.clientHeight * dpr,
    );
    this.requestRender();
    this.resizeListeners.forEach((fn) => fn());
  }

  private observeResize(): void {
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => this.syncCanvasSize());
    observer.observe(this.container);
    this.disposers.push(() => observer.disconnect());
  }
}
