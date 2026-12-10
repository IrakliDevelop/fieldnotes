import { describe, it, expect, expectTypeOf } from 'vitest';
import * as FN from './index';
import type {
  ActionsApi,
  ActionContext,
  ActionDefinition,
  ActionInvocation,
  ActionMenuPlacement,
  ActionSource,
  AddShapeOptions,
  InsertElementsOptions,
  BoardStrings,
  BoardStringsInput,
  CreateFrameOptions,
  FrameData,
  FrameElement,
  PresentationApi,
  PresentationStartOptions,
  PresentationState,
  PresentationSlide,
  PaletteApi,
  PaletteOptions,
  PaletteStrings,
  ShortcutsHelpApi,
  KeyStrings,
  StringEntry,
  StringValues,
  MountAutoSaveOptions,
  ExportImageOptions,
  ExportPdfOptions,
  ExportSvgOptions,
} from './index';
import type { ElementRenderContext } from './index';

describe('core public surface', () => {
  it('exports ElementRenderContext as a public type', () => {
    expectTypeOf<ElementRenderContext>().toMatchTypeOf<{ readonly theme: FN.ResolvedTheme }>();
  });
  it('exports the theme model without colour internals', () => {
    expect([
      typeof FN.resolveTheme,
      typeof FN.DEFAULT_THEME,
      typeof FN.LIGHT_THEME_TOKENS,
      typeof FN.DARK_THEME_TOKENS,
    ]).toEqual(['function', 'object', 'object', 'object']);
    const system: FN.Theme = 'system';
    const systemSpec: FN.Theme = { base: 'system' };
    // @ts-expect-error FixedTheme excludes system.
    const fixedString: FN.FixedTheme = system;
    // @ts-expect-error FixedTheme excludes system specs.
    const fixedSpec: FN.FixedTheme = systemSpec;
    expect([fixedString, fixedSpec]).toEqual(['system', { base: 'system' }]);
    for (const name of [
      'inkFor',
      'blendModeFor',
      'adaptColor',
      'oklabLightness',
      'flip',
      'createAdapter',
    ])
      expect(name in FN).toBe(false);
  });
  it('accepts only fixed export themes', () => {
    const light: ExportImageOptions['theme'] = 'light';
    const dark: ExportSvgOptions['theme'] = { base: 'dark' };
    const pdf: ExportPdfOptions['theme'] = { base: 'light', tokens: { board: '#fffbe6' } };
    // @ts-expect-error image exports cannot follow system preference.
    const imageSystem: ExportImageOptions['theme'] = 'system';
    // @ts-expect-error image exports cannot use a system specification.
    const imageSystemSpec: ExportImageOptions['theme'] = { base: 'system' };
    // @ts-expect-error SVG exports cannot follow system preference.
    const svgSystem: ExportSvgOptions['theme'] = 'system';
    // @ts-expect-error SVG exports cannot use a system specification.
    const svgSystemSpec: ExportSvgOptions['theme'] = { base: 'system' };
    // @ts-expect-error PDF exports cannot follow system preference.
    const pdfSystem: ExportPdfOptions['theme'] = 'system';
    // @ts-expect-error PDF exports cannot use a system specification.
    const pdfSystemSpec: ExportPdfOptions['theme'] = { base: 'system' };
    expect([
      light,
      dark,
      pdf,
      imageSystem,
      imageSystemSpec,
      svgSystem,
      svgSystemSpec,
      pdfSystem,
      pdfSystemSpec,
    ]).toHaveLength(9);
  });
  it('keeps bound-text-compatible shape factory results literal', () => {
    const rectangle = FN.createShape({ position: { x: 0, y: 0 }, size: { w: 80, h: 48 } });
    const ellipse = FN.createShape({
      position: { x: 0, y: 0 },
      size: { w: 80, h: 48 },
      shape: 'ellipse',
    });
    const line = FN.createShape({
      position: { x: 0, y: 0 },
      size: { w: 80, h: 48 },
      shape: 'line',
    });

    expectTypeOf(rectangle).toMatchTypeOf<FN.BoundTextContainer>();
    expectTypeOf(ellipse).toMatchTypeOf<FN.BoundTextContainer>();
    expectTypeOf(line).not.toMatchTypeOf<FN.BoundTextContainer>();
    expect(FN.createBoundText(rectangle).containerId).toBe(rectangle.id);
    expect(FN.createBoundText(rectangle, { text: 'label' }).containerId).toBe(rectangle.id);
    expect(
      FN.createBoundText(rectangle, { text: 'label' }, new FN.ElementRegistry()).containerId,
    ).toBe(rectangle.id);
    expect(FN.createBoundText(ellipse).containerId).toBe(ellipse.id);
  });

  it('exports bound text helpers and types without internal layout helpers', () => {
    const container: FN.BoundTextContainer | undefined = undefined;
    const layout: FN.BoundTextLayout<FN.BoundTextContainer> | undefined = undefined;
    const options: FN.CreateBoundTextOptions = { fontSize: 16 };
    expect([
      typeof FN.createBoundText,
      typeof FN.getBoundText,
      typeof FN.isBoundTextContainer,
    ]).toEqual(['function', 'function', 'function']);
    expect([container, layout, options.fontSize]).toEqual([undefined, undefined, 16]);
    for (const name of [
      'findBoundText',
      'layoutBoundText',
      'getBoundTextBox',
      'getBoundTextMinHeight',
    ])
      expect(name in FN).toBe(false);
  });
  it('reports VERSION 0.116.0', () => {
    expect(FN.VERSION).toBe('0.116.0');
  });

  it('exports MAX_IMAGE_ALT_LENGTH as 2000', () => {
    expect(FN.MAX_IMAGE_ALT_LENGTH).toBe(2000);
  });

  it('exports the elbow arrow document model without routing helpers', () => {
    const fixed: FN.ArrowFixedSegment = { axis: 'x', value: 24 };
    expect([FN.MAX_ARROW_FIXED_SEGMENTS, fixed]).toEqual([16, { axis: 'x', value: 24 }]);
    expect('routeElbowArrow' in FN).toBe(false);
    expect('buildAuthoredElbowPath' in FN).toBe(false);
  });

  it('exports text measurement helpers', () => {
    expect(typeof FN.measureText).toBe('function');
    expect(typeof FN.setTextMeasurer).toBe('function');
    expect(typeof FN.setTextFontFamily).toBe('function');
  });

  it('exports SVG font types without widening exportSvg', () => {
    const face: FN.ExportFontFace = { family: 'Inter', src: new Blob() };
    const error: FN.ExportFontError = {
      family: face.family,
      weight: 'normal',
      style: 'normal',
      reason: 'load',
    };
    const reason: FN.ExportFontErrorReason = error.reason;
    const options: FN.ExportFontOptions = { fonts: [face] };
    expect([reason, options.fonts?.[0]?.family, typeof FN.exportSvg]).toEqual([
      'load',
      'Inter',
      'function',
    ]);
  });

  it('exports the optional feature plugins and Viewport#exportDefaults', () => {
    expect([
      typeof FN.paletteFeature,
      typeof FN.presentationFeature,
      typeof FN.minimapFeature,
      typeof FN.defaultFeatures,
      typeof FN.Viewport.prototype.exportDefaults,
    ]).toEqual(['function', 'function', 'function', 'function', 'function']);
  });

  it('exports ExportDefaults and moves export methods off Viewport', () => {
    const viewport = new FN.Viewport(document.createElement('div'));
    const defaults: FN.ExportDefaults = viewport.exportDefaults();
    expect(
      ['exportImage', 'exportSVG', 'exportPDF'].filter((name) => name in FN.Viewport.prototype),
    ).toEqual([]);
    expect(defaults.options({ padding: 4 }).padding).toBe(4);
    viewport.destroy();
  });

  it('exports PDF export types and function', () => {
    const size: FN.PdfPageSize = 'a4';
    const options: FN.ExportPdfOptions = { pageSize: size };
    expect([typeof FN.exportPdf, options.pageSize]).toEqual(['function', 'a4']);
  });

  it('exports mount autosave options and no autosave without the option', () => {
    const options: MountAutoSaveOptions = { key: 'x' };
    const mounted = FN.mountViewport(document.createElement('div'), { autoSave: undefined });
    const configured = FN.mountViewport(document.createElement('div'), {
      autoSave: { ...options, adapter: new FN.MemoryAdapter() },
    });
    expect(mounted.autoSave).toBeNull();
    expect(configured.autoSave).toBeInstanceOf(FN.AutoSave);
    mounted.destroy();
    configured.destroy();
  });

  it('exports the frame element surface', () => {
    const data: FrameData = { title: 'Frame', color: '#64748b' };
    const options: CreateFrameOptions = { position: { x: 0, y: 0 }, size: { w: 80, h: 48 } };
    const frame: FrameElement = FN.createFrame(options);
    expect(FN.FRAME_ELEMENT_TYPE).toBe('core:frame');
    expect(FN.isFrameElement(frame)).toBe(true);
    expect(FN.frameElementDefinition.validateData(data)).toBe(true);
  });

  it('exports the link helpers', () => {
    expect(typeof FN.isAllowedLink).toBe('function');
    expect(typeof FN.normalizeLink).toBe('function');
    expect(typeof FN.isPasteLink).toBe('function');
    expect(typeof FN.elementLink).toBe('function');
    expect(typeof FN.parseElementLink).toBe('function');
  });

  it('exports the asset resolver types and keeps the content inserter internal', () => {
    expectTypeOf<FN.ViewportOptions['assets']>().toEqualTypeOf<FN.AssetResolver | undefined>();
    expectTypeOf<FN.AssetResolver['upload']>().toEqualTypeOf<
      (file: File, context: FN.AssetUploadContext) => Promise<{ src: string }>
    >();
    expectTypeOf<FN.AssetUploadContext['kind']>().toEqualTypeOf<'drop' | 'paste' | 'import'>();
    expectTypeOf<NonNullable<FN.ViewportOptions['onImageError']>>().toEqualTypeOf<
      (info: FN.ImageErrorInfo) => void
    >();
    expectTypeOf<FN.ImageErrorInfo['reason']>().toEqualTypeOf<'load' | 'upload' | undefined>();
    for (const name of [
      'ContentInserter',
      'textHtmlFromPlain',
      'MAX_PASTE_TEXT_CHARS',
      'insertClones',
      'offsetElement',
      'prepareTemplate',
    ]) {
      expect(name in FN, `${name} should not be exported`).toBe(false);
    }
  });

  it('keeps the diamond, arrow-end and bound-text layout helpers internal', () => {
    for (const name of [
      'diamondVertices',
      'diamondPath',
      'getArrowEndBounds',
      'layoutNewBoundText',
    ]) {
      expect(name in FN, `${name} should not be exported`).toBe(false);
    }
  });

  it('exports buildElements with the skeleton types', () => {
    expectTypeOf(FN.buildElements).toEqualTypeOf<
      (
        skeletons: readonly FN.ElementSkeleton[],
        options?: FN.BuildElementsOptions,
      ) => FN.CanvasElement[]
    >();
    expectTypeOf<FN.ElementSkeleton>().toEqualTypeOf<
      | FN.NoteSkeleton
      | FN.TextSkeleton
      | FN.ShapeSkeleton
      | FN.ArrowSkeleton
      | FN.FrameSkeleton
      | FN.ImageSkeleton
      | FN.StrokeSkeleton
    >();
    expectTypeOf<FN.ShapeSkeleton['label']>().toEqualTypeOf<
      string | FN.SkeletonLabel | undefined
    >();
    expectTypeOf<FN.ArrowSkeleton['from']>().toEqualTypeOf<FN.SkeletonEnd>();
    expect(FN.buildElements([{ type: 'note', x: 0, y: 0 }])).toHaveLength(1);
  });

  it('exports AddShapeOptions as the addShape options', () => {
    expectTypeOf<Parameters<FN.Viewport['addShape']>[0]>().toEqualTypeOf<
      AddShapeOptions | undefined
    >();
  });

  it('exports InsertElementsOptions as the insertElements options', () => {
    expectTypeOf<Parameters<FN.Viewport['insertElements']>[1]>().toEqualTypeOf<
      InsertElementsOptions | undefined
    >();
  });

  it('exports the motion setting type and keeps the motion source internal', () => {
    expectTypeOf<FN.ViewportOptions['motion']>().toEqualTypeOf<FN.MotionSetting | undefined>();
    expectTypeOf<FN.MotionSetting>().toEqualTypeOf<'system' | 'full' | 'reduced'>();
    for (const name of ['MotionSource', 'REDUCED_MOTION_QUERY', 'systemPrefersReducedMotion']) {
      expect(name in FN, `${name} should not be exported`).toBe(false);
    }
  });

  it('exports the clipboard codec without its internals', () => {
    expect(FN.FIELDNOTES_CLIPBOARD_TYPE).toBe('fieldnotes/clipboard');
    expect(typeof FN.encodeClipboard).toBe('function');
    expect(typeof FN.decodeClipboard).toBe('function');
    expectTypeOf<FN.ClipboardPayload>().toEqualTypeOf<{
      vendor: string;
      html: string;
      text: string;
    }>();
    expectTypeOf<FN.ClipboardEnvelope['type']>().toEqualTypeOf<'fieldnotes/clipboard'>();
    for (const name of [
      'hasClipboardMarker',
      'MAX_CLIPBOARD_CHARS',
      'CLIPBOARD_ENVELOPE_VERSION',
      'parseElements',
      'parseStateValue',
      'plainTextOf',
    ]) {
      expect(name in FN, `${name} should not be exported`).toBe(false);
    }
  });

  it('exports the library file without its internals', () => {
    expect(FN.FIELDNOTES_LIBRARY_TYPE).toBe('fieldnotes/library');
    expect(FN.LIBRARY_FILE_EXTENSION).toBe('.fieldnoteslib');
    expect(FN.LIBRARY_MIME_TYPE).toBe('application/vnd.fieldnotes.library+json');
    expectTypeOf(FN.parseLibrary).toEqualTypeOf<
      (input: unknown, registry?: FN.ElementRegistry) => FN.LibraryItem[] | null
    >();
    expectTypeOf(FN.serializeLibrary).toEqualTypeOf<(items: readonly FN.LibraryItem[]) => string>();
    expectTypeOf(FN.createLibraryItem).toEqualTypeOf<
      (viewport: FN.Viewport, ids?: readonly string[], name?: string) => FN.LibraryItem | null
    >();
    expectTypeOf<FN.LibraryItem>().toEqualTypeOf<{
      id: string;
      name?: string;
      elements: FN.CanvasElement[];
    }>();
    expectTypeOf<FN.LibraryFile>().toEqualTypeOf<{
      type: 'fieldnotes/library';
      version: 1;
      stateVersion: number;
      items: FN.LibraryItem[];
    }>();
    expect(FN.parseLibrary('nope')).toBeNull();
    for (const name of [
      'decodeElements',
      'withoutHostFields',
      'isAllowedImageSrc',
      'withinBounds',
      'MAX_NAME_LENGTH',
    ]) {
      expect(name in FN, `${name} should not be exported`).toBe(false);
    }
  });

  it('exports the Excalidraw converter', () => {
    expectTypeOf(FN.convertExcalidrawLibrary).toEqualTypeOf<
      (input: unknown) => FN.ExcalidrawConversion | null
    >();
    expectTypeOf<FN.ExcalidrawConversion>().toEqualTypeOf<{
      readonly items: FN.LibraryItem[];
      readonly skipped: Record<string, number>;
    }>();
    expect(FN.convertExcalidrawLibrary('{"type":"excalidrawlib","version":2}')).toBeNull();
    expect(
      FN.convertExcalidrawLibrary({ type: 'excalidrawlib', version: 2, libraryItems: [] }),
    ).toEqual({ items: [], skipped: {} });
  });

  it('exports the scene embed constants and types without the PNG chunk helpers', () => {
    expect(FN.SCENE_METADATA_TYPE).toBe('fieldnotes/scene');
    expect(FN.SCENE_PNG_KEYWORD).toBe('fieldnotes:scene');
    expectTypeOf<FN.SceneEnvelope['type']>().toEqualTypeOf<'fieldnotes/scene'>();
    expectTypeOf<FN.SceneEnvelope['state']>().toEqualTypeOf<FN.CanvasState>();
    expectTypeOf<FN.ExportImageOptions>().toMatchTypeOf<FN.SceneEmbedOptions>();
    expectTypeOf<FN.ExportSvgOptions>().toMatchTypeOf<FN.SceneEmbedOptions>();
    for (const name of [
      'crc32',
      'appendItxtChunk',
      'findItxtChunk',
      'MAX_SCENE_EMBED_BYTES',
      'buildSceneEnvelope',
      'serializeSceneEnvelope',
    ]) {
      expect(name in FN, `${name} should not be exported`).toBe(false);
    }
  });

  it('exports the scene file reader and constants without the file classifiers', async () => {
    expect(FN.FIELDNOTES_FILE_EXTENSION).toBe('.fieldnotes');
    expect(FN.FIELDNOTES_MIME_TYPE).toBe('application/vnd.fieldnotes+json');
    expect(await FN.readSceneFile(new Blob(['not a board']))).toBeNull();
    expectTypeOf(FN.readSceneFile).returns.toEqualTypeOf<Promise<FN.CanvasState | null>>();
    for (const name of [
      'isBoardFile',
      'isSceneImageFile',
      'isTextFile',
      'MAX_SCENE_FILE_BYTES',
      'MAX_TEXT_FILE_BYTES',
    ]) {
      expect(name in FN, `${name} should not be exported`).toBe(false);
    }
  });

  it('exports the camera view, animator, and focus presence surface', () => {
    expect(typeof FN.captureCameraView).toBe('function');
    expect(typeof FN.fitZoomForView).toBe('function');
    expect(typeof FN.cameraOriginForView).toBe('function');
    expect(typeof FN.applyCameraView).toBe('function');
    expect(typeof FN.CameraAnimator).toBe('function');
    expect(typeof FN.isFocusPresence).toBe('function');
    expect(typeof FN.toFocusPresence).toBe('function');
    expect(FN.FOCUS_PRESENCE_KIND).toBe('focus');
    expect(typeof FN.RemoteFocusReceiver).toBe('function');
  });

  it('exports the presentation surface', () => {
    expect(typeof FN.createPresentationSource).toBe('function');
    const api: PresentationApi | undefined = undefined;
    const state: PresentationState | undefined = undefined;
    const slide: PresentationSlide | undefined = undefined;
    const options: PresentationStartOptions | undefined = undefined;
    expect([api, state, slide, options]).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('exports the palette surface', () => {
    const palette: PaletteApi | undefined = undefined;
    const help: ShortcutsHelpApi | undefined = undefined;
    const strings: PaletteStrings | undefined = undefined;
    const options: PaletteOptions | undefined = undefined;
    expect([palette, help, strings, options]).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('exports the board strings table and its types', () => {
    const table: BoardStrings = FN.resolveBoardStrings();
    const input: BoardStringsInput = { keys: { ctrl: 'Strg' } };
    const keys: KeyStrings = FN.resolveBoardStrings(input).keys;
    const entry: StringEntry = '{n}';
    const values: StringValues = { n: 1 };
    expect([table.keys.ctrl, keys.ctrl, FN.formatString(entry, values)]).toEqual([
      'Ctrl',
      'Strg',
      '1',
    ]);
  });

  it('does not export internal machinery (trimmed before 1.0)', () => {
    const removed = [
      'ElementRenderer',
      'InputHandler',
      'InputFilter',
      'DoubleTapDetector',
      'NoteEditor',
      'NoteToolbar',
      'ContextMenu',
      'Background',
      'EventBus',
      'Quadtree',
      'HistoryRecorder',
      'AddElementCommand',
      'RemoveElementCommand',
      'UpdateElementCommand',
      'BatchCommand',
      'CreateLayerCommand',
      'RemoveLayerCommand',
      'UpdateLayerCommand',
      'isBindable',
      'getElementCenter',
      'getEdgeIntersection',
      'findBindTarget',
      'findBoundArrows',
      'updateBoundArrow',
      'clearStaleBindings',
      'unbindArrow',
      'createId',
      'formatId',
      'randomClientComponent',
      'sanitizeNoteHtml',
      'isNoteContentEmpty',
      'DEFAULT_FONT_SIZE_PRESETS',
      'exportState',
      'parseState',
      // internal helpers that must stay off the public surface
      'translateElementPatch',
      'computeSnapGuides',
      'expandToGroups',
      'rotatePoint',
      'rotatedAABB',
      'normalizeAngle',
      'withRotation',
      // select-tool decomposition internals
      'getOverlayLayout',
      'hitTestResizeHandle',
      'computeRotatedResize',
      // viewport decomposition internals
      'SelectionOps',
      'GridController',
      'createWrapper',
      'ViewportInteractions',
      // element-renderer decomposition internals
      'renderStroke',
      'renderTemplate',
      'templateAimKnob',
      'hitTestTemplateAimHandle',
      // template-tool and select-resize rectangle internals
      'hitTestRectangleLengthHandle',
      'hitTestRectangleWidthHandle',
      'computeRectangleLengthResize',
      'computeRectangleWidthResize',
      'defaultRectWidth',
      // input-handler decomposition internals
      'KeyboardHandler',
      // pan-inertia controller internal
      'PanInertia',
      // minimap internals
      'Minimap',
      'computeMinimapTransform',
      // selection-rotate internals
      'rotationPivot',
      'rotateElementPatch',
      'unionBounds',
      'BoundedElement',
      // canvas-routed html painting and element-activation internals
      'paintHtmlElement',
      'HtmlPaintDiagnosticDeduper',
      'ElementActivation',
      'DEFAULT_ACTIVATION_SLOP_PX',
      'DEFAULT_ACTIVATION_DOUBLE_DELAY_MS',
      // viewport-source internals
      'STYLE_KEYS',
      'ElementHierarchy',
      'validateHierarchy',
      'framePresentationSlides',
      'PresentationMode',
      'createPresentationActions',
      'frameContentBounds',
      'CommandPalette',
      'ShortcutsHelp',
      'openDialogShell',
      'focusBoard',
      'searchActions',
      'buildHelpSections',
      'revealView',
      'resolvePaletteStrings',
      'foldText',
      'createPaletteActions',
      'ensurePaletteStyles',
      'DEFAULT_PALETTE_STRINGS',
      'FIXED_HELP_ROWS',
      'SceneSearch',
      'describeElement',
      'describeSelection',
      'excerpt',
      'DEFAULT_A11Y_STRINGS',
      'fillTemplate',
      'Announcer',
      'boardA11yFeature',
      'ANNOUNCE_DELAY_MS',
      'KeyboardNavigation',
      'readingOrder',
      'minimalRevealView',
      'BoardStringsSource',
      'legacyStrings',
    ];
    for (const name of removed) {
      expect(name in FN, `${name} should not be exported`).toBe(false);
    }
  });

  it('keeps the tier-1 surface and reusable helpers', () => {
    const kept = [
      'Viewport',
      'AutoSave',
      'MemoryAdapter',
      'LocalStorageAdapter',
      'IndexedDBAdapter',
      'exportImage',
      'exportSvg',
      'Camera',
      'MinimapController',
      'ElementStore',
      'LayerManager',
      'ToolManager',
      'HistoryStack',
      'HandTool',
      'PencilTool',
      'EraserTool',
      'SelectTool',
      'ArrowTool',
      'NoteTool',
      'TextTool',
      'ImageTool',
      'ShapeTool',
      'FrameTool',
      'LaserTool',
      'PingTool',
      'PingInput',
      'RemotePingOverlay',
      'createStroke',
      'createNote',
      'createArrow',
      'snapPoint',
      'getArrowControlPoint',
      'getArrowBounds',
      'getElementBounds',
      'getElementsBoundingBox',
      'toggleBold',
      'getActiveFormats',
      'styleToPatch',
      'getElementStyle',
      'DEFAULT_BOARD_STRINGS',
      'resolveBoardStrings',
      'formatString',
      'formatBinding',
    ];
    for (const name of kept) {
      expect(name in FN, `${name} should be exported`).toBe(true);
    }
  });

  it('exports the html painter and activation surface', async () => {
    const api = await import('./index');
    for (const name of ['HtmlPainterRegistry', 'resolveHtmlRouting', 'HtmlPainterMissingError']) {
      expect(api).toHaveProperty(name);
    }
  });

  it('exposes the viewport html-painter and activation methods', async () => {
    const { Viewport } = await import('./index');
    for (const method of [
      'getHtmlPainters',
      'expectCanvasHtmlTypes',
      'registerHtmlPainter',
      'onHtmlPaintDiagnostic',
      'setActivation',
      'onElementActivate',
    ]) {
      expect(typeof Viewport.prototype[method as keyof InstanceType<typeof Viewport>]).toBe(
        'function',
      );
    }
  });

  it('exports the element rect tracking surface', async () => {
    const FN = await import('./index');
    expect(typeof FN.ElementRectTracker).toBe('function');
    expect(typeof FN.computeElementRects).toBe('function');
    expect(typeof FN.elementRectsEqual).toBe('function');
  });

  it('exports the viewport source factories and state types', () => {
    const factories = [
      FN.createCameraSource,
      FN.createElementsSource,
      FN.createElementsSelectorSource,
      FN.createElementSource,
      FN.createCanvasSizeSource,
      FN.createPeersSource,
      FN.createSelectionSource,
      FN.createSelectionOpsSource,
      FN.createSelectionStyleSource,
      FN.createSelectionStyleDetailsSource,
      FN.createHistorySource,
      FN.createLayersSource,
      FN.createActiveToolSource,
      FN.createShortcutsSource,
      FN.createToolOptionsSource,
    ];
    for (const factory of factories) expect(factory).toBeTypeOf('function');
    const camera: FN.CameraState = { x: 0, y: 0, zoom: 1 };
    const history: FN.HistoryState = { canUndo: false, canRedo: false };
    const size: FN.CanvasSize = { w: 3, h: 4 };
    const layers: FN.LayersState = { layers: [], activeLayerId: '' };
    const ops: FN.SelectionOpsState = {
      selectedIds: [],
      canGroup: false,
      canUngroup: false,
      canAlign: false,
      canDistribute: false,
      canFlip: false,
      isLocked: null,
    };
    const source: FN.ViewportSource<number> = {
      subscribe: () => () => undefined,
      getSnapshot: () => 1,
    };
    expect([
      camera.zoom,
      history.canUndo,
      size.w,
      layers.activeLayerId,
      ops.isLocked,
      source.getSnapshot(),
    ]).toEqual([1, false, 3, '', null, 1]);
  });

  it('exports camera constraints without replacing the viewport CameraState', () => {
    const previous: FN.CameraConstraintState = { position: { x: 0, y: 0 }, zoom: 1 };
    const constraint: FN.CameraConstraint = (next, seenPrevious) => {
      expect(seenPrevious).toEqual(previous);
      return next;
    };
    const next = constraint({ position: { x: 3, y: 4 }, zoom: 2 }, previous);
    const camera: FN.CameraState = { x: 5, y: 6, zoom: 7 };
    expect([next.position, next.zoom, camera]).toEqual([{ x: 3, y: 4 }, 2, camera]);
  });

  it('exports mountViewport for framework bindings', () => {
    expect(typeof FN.mountViewport).toBe('function');
    const tools = FN.createDefaultTools();
    const opts: FN.MountViewportOptions = { tools, changeDebounceMs: 0 };
    const members: (keyof FN.MountedViewport)[] = [
      'viewport',
      'autoSave',
      'setTool',
      'addTools',
      'setTools',
      'destroy',
    ];
    expect([opts.tools, opts.changeDebounceMs, members.length]).toEqual([tools, 0, 6]);
  });

  it('exports attachHostElement for framework bindings', () => {
    expect(typeof FN.attachHostElement).toBe('function');
    const geometry: FN.HostElementGeometry = { position: { x: 1, y: 2 }, size: { w: 3, h: 4 } };
    const members: (keyof FN.HostElementHandle)[] = ['setGeometry', 'destroy'];
    expect([geometry.position, geometry.size, members.length]).toEqual([
      { x: 1, y: 2 },
      { w: 3, h: 4 },
      2,
    ]);
  });

  it('exports the live stroke preview surface', () => {
    expect(FN.RemoteStrokeOverlay).toBeTypeOf('function');
    expect(FN.isStrokePreviewPresence).toBeTypeOf('function');
    expect(FN.toStrokePreviewPresence({ id: 's', cleared: true })).toEqual({
      kind: 'stroke',
      id: 's',
      cleared: true,
    });
    expect(FN.STROKE_PREVIEW_PRESENCE_KIND).toBe('stroke');
    const preview: FN.StrokePreview = { id: 's', cleared: true };
    const presence: FN.StrokePreviewPresence = { ...preview, kind: 'stroke' };
    const options: FN.RemoteStrokeOverlayOptions = { staleMs: 1 };
    const host: FN.RemoteStrokeOverlayHost | null = null;
    expect([presence.kind, options.staleMs, host]).toEqual(['stroke', 1, null]);
  });

  it('reads VERSION 0.116.0 from a dynamic import', async () => {
    const { VERSION } = await import('./index');
    expect(VERSION).toBe('0.116.0');
  });

  it('does not re-export VTT-domain symbols (moved to @fieldnotes/vtt)', () => {
    const vttOnly = [
      'PathTool',
      'RemotePathOverlay',
      'isPathPresence',
      'toPathPresence',
      'PATH_PRESENCE_KIND',
      'smartSnap',
      'snapToHexCenter',
      'snapToCellCenter',
      'snapFootprintCenter',
      'footprintFromSize',
      'getHexDistance',
      'getHexCellsInRadius',
      'drawHexPath',
      'pathDistanceCells',
      'gridDistanceCells',
    ];
    for (const name of vttOnly) {
      expect(name in FN, `${name} should not be in core`).toBe(false);
    }
  });

  it('exports the fractional order key and legacy order surface', () => {
    expect(FN.generateKeyBetween).toBeTypeOf('function');
    expect(FN.generateNKeysBetween).toBeTypeOf('function');
    expect(FN.isValidIndexKey).toBeTypeOf('function');
    expect(FN.assignLegacyOrder).toBeTypeOf('function');
  });

  it('exports pickBaseFields', () => {
    expect(FN.pickBaseFields).toBeTypeOf('function');
  });

  it('exports createDefaultTools', () => {
    expect(FN.createDefaultTools).toBeTypeOf('function');
  });

  it('exports LingerOverlay as a public utility', () => {
    expect(FN.LingerOverlay).toBeTypeOf('function');
  });

  it('exports the shared-presence (awareness) surface', () => {
    expect(FN.isAwarenessPresence).toBeTypeOf('function');
    expect(FN.AWARENESS_PRESENCE_KIND).toBe('awareness');
    expect(FN.AWARENESS_MAX_SELECTION).toBe(256);
    expect(FN.PeerRoster).toBeTypeOf('function');
    expect(FN.LocalAwareness).toBeTypeOf('function');
    expect(FN.RemoteCursorOverlay).toBeTypeOf('function');
    expect(FN.RemoteSelectionOverlay).toBeTypeOf('function');
    expect(FN.defaultPeerColor).toBeTypeOf('function');
    expect(FN.PEER_COLORS).toHaveLength(12);
    expect(FN.attachAwareness).toBeTypeOf('function');
  });

  it('exports the Phase 1 extension point surface', () => {
    expect(typeof FN.createServiceKey).toBe('function');
    expect(typeof FN.ConstraintServiceProxy).toBe('function');
    expect(typeof FN.createRenderHooks).toBe('function');
    expect(typeof FN.TypedHookRegistry).toBe('function');
    expect(typeof FN.migrateElementData).toBe('function');
  });

  it('exports action registry types', () => {
    // Type-only exports: verify they resolve at the type level.
    // The DTS build will fail if any of these are missing from index.ts.
    const _apiCheck: ActionsApi | undefined = undefined;
    const _ctxCheck: ActionContext | undefined = undefined;
    const _defCheck: ActionDefinition | undefined = undefined;
    const _invCheck: ActionInvocation | undefined = undefined;
    const _menuCheck: ActionMenuPlacement | undefined = undefined;
    const _srcCheck: ActionSource | undefined = undefined;

    // Suppress unused-variable warnings while still asserting presence.
    expect(_apiCheck).toBeUndefined();
    expect(_ctxCheck).toBeUndefined();
    expect(_defCheck).toBeUndefined();
    expect(_invCheck).toBeUndefined();
    expect(_menuCheck).toBeUndefined();
    expect(_srcCheck).toBeUndefined();
  });
});
