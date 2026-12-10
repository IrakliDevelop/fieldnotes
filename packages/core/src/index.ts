export const VERSION = '0.115.0';

export { resolveTheme, DEFAULT_THEME, LIGHT_THEME_TOKENS, DARK_THEME_TOKENS } from './canvas/theme';
export type {
  Theme,
  FixedTheme,
  ThemeBase,
  ThemeSpec,
  FixedThemeSpec,
  SystemThemeSpec,
  ThemeTokens,
  ResolvedTheme,
} from './canvas/theme';
export type { MotionSetting } from './canvas/motion';

export type { Point, StrokePoint, Size, Bounds } from './core/types';
/** Context passed to extension element renderers. */
export type { ElementRenderContext } from './elements/types';
export { snapPoint } from './core/snap';
export { measureText, setTextFontFamily, setTextMeasurer } from './elements/text-measure';
export type { TextMeasurer } from './elements/text-measure';
export {
  CANVAS_STATE_VERSION,
  migrateElementData,
  registerLegacyStateMigrator,
  unregisterLegacyStateMigrator,
} from './core/state-serializer';
export type {
  CanvasState,
  ImportableCanvasState,
  LegacyCanvasState,
  LegacyStateMigrator,
} from './core/state-serializer';
export { generateKeyBetween, generateNKeysBetween, isValidIndexKey } from './core/fractional-index';
export { assignLegacyOrder } from './core/legacy-order';
export { AutoSave } from './core/auto-save';
export type { AutoSaveOptions } from './core/auto-save';
export { MemoryAdapter } from './core/storage/memory-adapter';
export { LocalStorageAdapter } from './core/storage/local-storage-adapter';
export { IndexedDBAdapter } from './core/storage/indexeddb-adapter';
export type { StorageAdapter } from './core/storage/storage-adapter';
export type { IndexedDBAdapterOptions } from './core/storage/indexeddb-adapter';

export { Camera } from './canvas/camera';
export type {
  CameraOptions,
  CameraChangeInfo,
  CameraConstraintState,
  CameraConstraint,
} from './canvas/camera';
export type { BackgroundOptions, BackgroundPattern } from './canvas/background';
export type { ShortcutOptions, ShortcutBindings, ShortcutsApi } from './canvas/shortcut-map';
export type {
  ActionsApi,
  ActionContext,
  ActionDefinition,
  ActionInvocation,
  ActionMenuPlacement,
  ActionSource,
} from './actions/types';
export { Viewport } from './canvas/viewport';
export type {
  ViewportOptions,
  ExportDefaults,
  AlignEdge,
  DistributeAxis,
  RotateDirection,
} from './canvas/viewport';
export {
  ElementRectTracker,
  computeElementRects,
  elementRectsEqual,
} from './canvas/element-rect-tracker';
export type {
  ElementRect,
  ElementRectMatch,
  ElementRectMatchError,
  ElementRectTrackerOptions,
  RectTrackerHost,
} from './canvas/element-rect-tracker';
export type { HitTestOptions } from './canvas/viewport';
export {
  createCameraSource,
  createElementsSource,
  createElementsSelectorSource,
  createElementSource,
  createCanvasSizeSource,
  createPeersSource,
  createSelectionSource,
  createSelectionOpsSource,
  createSelectionStyleSource,
  createSelectionStyleDetailsSource,
  createHistorySource,
  createLayersSource,
  createActiveToolSource,
  createPresentationSource,
  createShortcutsSource,
  createToolOptionsSource,
} from './canvas/viewport-sources';
export type {
  ViewportSource,
  CameraState,
  CanvasSize,
  HistoryState,
  LayersState,
  SelectionOpsState,
} from './canvas/viewport-sources';
export { mountViewport } from './canvas/mount-viewport';
export type {
  MountAutoSaveOptions,
  MountViewportOptions,
  MountedViewport,
} from './canvas/mount-viewport';
export { attachHostElement } from './canvas/host-element';
export type { HostElementGeometry, HostElementHandle } from './canvas/host-element';
export type {
  ViewportPlugin,
  PluginConfigureContext,
  PluginStartContext,
  RequiredCapabilities,
  RenderSurfaceName,
} from './canvas/viewport-plugin';
export { exportImage } from './canvas/export-image';
export type {
  ExportAssetError,
  ExportAssetErrorReason,
  ExportImageOptions,
  ExportResourceOptions,
} from './canvas/export-image';
export { exportPdf } from './canvas/export-pdf';
export type { ExportPdfOptions, PdfPageSize } from './canvas/export-pdf';
export { exportSvg } from './canvas/export-svg';
export type { ExportSvgOptions } from './canvas/export-svg';
export type {
  ExportFontFace,
  ExportFontError,
  ExportFontErrorReason,
  ExportFontOptions,
} from './canvas/export-fonts';
export { SCENE_METADATA_TYPE, SCENE_PNG_KEYWORD } from './canvas/scene-embed';
export type { SceneEmbedOptions, SceneEnvelope } from './canvas/scene-embed';
export {
  FIELDNOTES_FILE_EXTENSION,
  FIELDNOTES_MIME_TYPE,
  readSceneFile,
} from './canvas/scene-file';
export type {
  HtmlExportError,
  HtmlExportErrorReason,
  HtmlExportOptions,
  HtmlExportRenderer,
} from './canvas/html-export';
export type { RenderStatsSnapshot } from './canvas/render-stats';
export type { OverlayRenderer } from './canvas/render-loop';
export { LingerOverlay } from './canvas/linger-overlay';
export type { LingerOverlayHost, LingerOverlayOptions, LingerDraw } from './canvas/linger-overlay';
export {
  RemoteLaserOverlay,
  isLaserTrailPresence,
  toLaserTrailPresence,
  LASER_TRAIL_PRESENCE_KIND,
} from './canvas/remote-laser-overlay';
export type {
  LaserTrailPresence,
  RemoteLaserOverlayHost,
  RemoteLaserOverlayOptions,
} from './canvas/remote-laser-overlay';
export {
  RemoteStrokeOverlay,
  isStrokePreviewPresence,
  toStrokePreviewPresence,
  STROKE_PREVIEW_PRESENCE_KIND,
} from './canvas/remote-stroke-overlay';
export type {
  StrokePreviewPresence,
  RemoteStrokeOverlayHost,
  RemoteStrokeOverlayOptions,
} from './canvas/remote-stroke-overlay';
export {
  RemotePingOverlay,
  isPingPresence,
  toPingPresence,
  PING_PRESENCE_KIND,
} from './canvas/remote-ping-overlay';
export type {
  PingPresence,
  RemotePingOverlayHost,
  RemotePingOverlayOptions,
} from './canvas/remote-ping-overlay';
export { PingInput } from './canvas/ping-input';
export type { PingInputHost, PingInputOptions } from './canvas/ping-input';
export { MinimapController } from './canvas/minimap-controller';
export type { MinimapControllerOptions } from './canvas/minimap-controller';
export {
  captureCameraView,
  fitZoomForView,
  cameraOriginForView,
  applyCameraView,
} from './canvas/camera-view';
export type { CameraView } from './canvas/camera-view';
export type {
  PresentationApi,
  PresentationSlide,
  PresentationStartOptions,
  PresentationState,
} from './canvas/presentation';
export { presentationFeature } from './canvas/features/presentation-feature';
export { paletteFeature } from './canvas/features/palette-feature';
export { minimapFeature } from './canvas/features/minimap-feature';
export { defaultFeatures } from './canvas/features/default-feature';
export type { PaletteApi } from './canvas/command-palette';
export type { ShortcutsHelpApi } from './canvas/shortcuts-help';
export type { PaletteOptions, PaletteStrings } from './canvas/palette-strings';
export type { A11yOptions, A11yStrings } from './canvas/a11y-strings';
export { DEFAULT_BOARD_STRINGS, resolveBoardStrings, formatString } from './canvas/board-strings';
export { formatBinding } from './canvas/format-binding';
export type {
  BoardStrings,
  BoardStringsInput,
  KeyStrings,
  StringEntry,
  StringValues,
} from './canvas/board-strings';
export { CameraAnimator } from './canvas/camera-animator';
export type {
  CameraAnimatorOptions,
  CameraAnimationEndReason,
  FrameScheduler,
} from './canvas/camera-animator';
export { isFocusPresence, toFocusPresence, FOCUS_PRESENCE_KIND } from './canvas/focus-presence';
export type { FocusPresence, FocusAudience } from './canvas/focus-presence';
export { RemoteFocusReceiver } from './canvas/remote-focus-receiver';
export type {
  FocusRole,
  RemoteFocusReceiverHost,
  RemoteFocusReceiverOptions,
} from './canvas/remote-focus-receiver';
export {
  isAwarenessPresence,
  AWARENESS_PRESENCE_KIND,
  AWARENESS_MAX_SELECTION,
} from './canvas/awareness-presence';
export type { AwarenessPresence, AwarenessIdentity } from './canvas/awareness-presence';
export { PeerRoster } from './canvas/awareness-roster';
export type { Peer, PeerLeaveReason, PeerRosterOptions } from './canvas/awareness-roster';
export { LocalAwareness } from './canvas/awareness-publisher';
export type {
  LocalAwarenessHost,
  LocalAwarenessOptions,
  AwarenessFields,
} from './canvas/awareness-publisher';
export { RemoteCursorOverlay, defaultPeerColor, PEER_COLORS } from './canvas/remote-cursor-overlay';
export type {
  RemoteCursorOverlayHost,
  RemoteCursorOverlayOptions,
} from './canvas/remote-cursor-overlay';
export { RemoteSelectionOverlay } from './canvas/remote-selection-overlay';
export type {
  RemoteSelectionOverlayHost,
  RemoteSelectionOverlayOptions,
} from './canvas/remote-selection-overlay';
export { attachAwareness } from './canvas/attach-awareness';
export type {
  PresenceChannel,
  AwarenessViewport,
  AttachAwarenessOptions,
  AwarenessHandle,
} from './canvas/attach-awareness';
export {
  HtmlPainterRegistry,
  HtmlPainterMissingError,
  resolveHtmlRouting,
} from './canvas/html-painter-registry';
export type { HtmlPaintContext, HtmlPainter, HtmlRouting } from './canvas/html-painter-registry';
export type { HtmlPaintDiagnostic, HtmlRenderTarget } from './canvas/html-paint-diagnostics';
export type {
  ActivationGesture,
  ElementActivationEvent,
  ActivationOptions,
} from './canvas/element-activation';

export { ElementStore } from './elements/element-store';
export type { ElementUpdateEvent } from './elements/element-store';
export type { ElementChangeMeta } from './elements/element-store';
export type { FontSizePreset } from './elements/note-toolbar';
export {
  FRAME_ELEMENT_TYPE,
  frameElementDefinition,
  createFrame,
  isFrameElement,
} from './elements/frame-element';
export type { FrameElement, FrameData, CreateFrameOptions } from './elements/frame-element';
export {
  toggleBold,
  toggleItalic,
  toggleUnderline,
  toggleStrikethrough,
  setFontSize,
  getActiveFormats,
} from './elements/note-formatting';
export type { ActiveFormats } from './elements/note-formatting';
export {
  createStroke,
  createNote,
  createArrow,
  createImage,
  createHtmlElement,
  createText,
  createShape,
  DEFAULT_NOTE_FONT_SIZE,
} from './elements/element-factory';
export { createBoundText, getBoundText, isBoundTextContainer } from './elements/bound-text';
export { buildElements } from './elements/skeleton';
export type {
  ArrowSkeleton,
  BuildElementsOptions,
  ElementSkeleton,
  FrameSkeleton,
  ImageSkeleton,
  NoteSkeleton,
  ShapeSkeleton,
  SkeletonEnd,
  SkeletonLabel,
  StrokeSkeleton,
  TextSkeleton,
} from './elements/skeleton';
export { pickBaseFields } from './elements/base-fields';
export {
  isAllowedLink,
  normalizeLink,
  isPasteLink,
  elementLink,
  parseElementLink,
} from './elements/link';
export {
  FIELDNOTES_CLIPBOARD_TYPE,
  encodeClipboard,
  decodeClipboard,
} from './canvas/clipboard-codec';
export type { ClipboardEnvelope, ClipboardPayload } from './canvas/clipboard-codec';
export {
  FIELDNOTES_LIBRARY_TYPE,
  LIBRARY_FILE_EXTENSION,
  LIBRARY_MIME_TYPE,
  parseLibrary,
  serializeLibrary,
  createLibraryItem,
} from './canvas/library-file';
export type { LibraryFile, LibraryItem } from './canvas/library-file';
export { convertExcalidrawLibrary } from './canvas/excalidraw-library';
export type { ExcalidrawConversion } from './canvas/excalidraw-library';
export type {
  AddShapeOptions,
  AssetResolver,
  AssetUploadContext,
  ImageErrorInfo,
  InsertElementsOptions,
} from './canvas/content-inserter';
export {
  getArrowControlPoint,
  getArrowMidpoint,
  getBendFromPoint,
  getArrowTangentAngle,
  isNearBezier,
  getArrowBounds,
} from './elements/arrow-geometry';
export { getElementBounds, boundsIntersect } from './elements/element-bounds';
export { styleToPatch, getElementStyle } from './elements/element-style';
export type { ElementStyle } from './elements/element-style';
export type { SelectionStyleDetails } from './canvas/selection-ops';
export { getElementsBoundingBox } from './elements/bounds';
export type {
  BaseElement,
  Binding,
  CanvasElement,
  ElementType,
  StrokeElement,
  NoteElement,
  ArrowElement,
  ArrowFixedSegment,
  ArrowStrokeStyle,
  ImageElement,
  HtmlElement,
  TextElement,
  ShapeElement,
  ShapeKind,
  FlipAxis,
  ExtensionElementEnvelope,
  ExtensionInteractionHandle,
  ExtensionInteractionContext,
  ElementInteractionAdapter,
  ElementTypeDefinition,
  ElementTypeAdapter,
  ElementTypeKey,
  BoundTextLayout,
} from './elements/types';
export { MAX_ARROW_FIXED_SEGMENTS, MAX_IMAGE_ALT_LENGTH } from './elements/types';
export type { BoundTextContainer, CreateBoundTextOptions } from './elements/bound-text';
export { ElementRegistry } from './elements/element-registry';
export { getDefaultElementRegistry, setDefaultElementRegistry } from './elements/default-registry';
export { TypedHookRegistry, createRenderHooks } from './canvas/render-hooks';
export type {
  ViewportSlot,
  HookRegistrationOptions,
  RenderSurfaceDimensions,
  ViewportRenderHooks,
  MinimapRenderHooks,
  MinimapMapping,
  ImageExportHooks,
  ImageExportMapping,
  SvgExportHooks,
  SvgExportMapping,
  RenderHooks,
} from './canvas/render-hooks';
export { PluginStateManager } from './core/plugin-state-manager';
export type {
  PluginHandle,
  PersistedPluginState,
  NotificationController,
  PluginLoadResult,
  PreparedPluginState,
  PluginPrepareResult,
} from './core/plugin-state-manager';
export { createServiceKey } from './core/service-key';
export type { ServiceKey } from './core/service-key';
export { ConstraintServiceProxy } from './core/constraint-service';
export type {
  PointConstraintService,
  ConstraintServiceAccess,
  ConstraintOptions,
  ConstraintInfo,
} from './core/constraint-service';

export type { Command } from './history/types';
export { HistoryStack } from './history/history-stack';
export type { HistoryStackOptions } from './history/history-stack';

export { ToolManager } from './tools/tool-manager';
export { createDefaultTools } from './tools/default-tools';
export { HandTool } from './tools/hand-tool';
export { PencilTool } from './tools/pencil-tool';
export type { PencilToolOptions, StrokePreview } from './tools/pencil-tool';
export { EraserTool } from './tools/eraser-tool';
export type { EraserToolOptions } from './tools/eraser-tool';
export { SelectTool } from './tools/select-tool';
export type { SelectToolOptions } from './tools/select-tool';
export type { SelectDragInfo, SelectDragObserver } from './tools/select-drag';
// Selection-handle metrics, so extension adapters hit-test and draw handles
// at the same size as core's selection overlay.
export { HANDLE_SIZE, HANDLE_HIT_PADDING } from './tools/select-overlay';
export { ArrowTool } from './tools/arrow-tool';
export type { ArrowToolOptions } from './tools/arrow-tool';
export { NoteTool } from './tools/note-tool';
export type { NoteToolOptions } from './tools/note-tool';
export { TextTool } from './tools/text-tool';
export type { TextToolOptions } from './tools/text-tool';
export { ImageTool } from './tools/image-tool';
export type { ImageToolOptions } from './tools/image-tool';
export { ShapeTool } from './tools/shape-tool';
export type { ShapeToolOptions } from './tools/shape-tool';
export { FrameTool } from './tools/frame-tool';
export { LaserTool } from './tools/laser-tool';
export type { LaserToolOptions, LaserTrailEmission } from './tools/laser-tool';
export { PingTool } from './tools/ping-tool';
export type { PingToolOptions, PingEmission } from './tools/ping-tool';
export type { Tool, ToolContext, PointerState, ToolName } from './tools/types';

export { LayerManager } from './layers/layer-manager';
export type { Layer } from './layers/types';
