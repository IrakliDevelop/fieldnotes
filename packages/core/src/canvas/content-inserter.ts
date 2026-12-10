import type { Point, Size } from '../core/types';
import type { CanvasState } from '../core/state-serializer';
import type { ElementStore } from '../elements/element-store';
import type { ElementRegistry } from '../elements/element-registry';
import type { CanvasElement, ShapeKind } from '../elements/types';
import type { Tool } from '../tools/types';
import { createImage, createShape, createText } from '../elements/element-factory';
import { escapePlainTextHtml } from '../elements/note-sanitizer';
import { measureText } from '../elements/text-measure';
import { getElementsBoundingBox } from '../elements/bounds';
import { parseElementLink } from '../elements/link';
import { insertClones, offsetElement, prepareTemplate } from './insert-clones';
import { isBoardFile, isSceneImageFile, isTextFile, readSceneFile } from './scene-file';

/** Why the host is being asked to upload an image. */
export interface AssetUploadContext {
  kind: 'drop' | 'paste' | 'import';
}

/** Host upload for dropped, pasted and imported images; resolves to the hosted `src`. */
export interface AssetResolver {
  upload(file: File, context: AssetUploadContext): Promise<{ src: string }>;
}

/** An image that failed to load or upload; `elementIds` is empty when nothing was inserted. */
export interface ImageErrorInfo {
  src: string;
  elementIds: string[];
  cause?: unknown;
  reason?: 'load' | 'upload';
}

export type InsertKind = 'drop' | 'paste';

/** `viewport.insertElements` options. */
export interface InsertElementsOptions {
  /** World point the inserted set's bounding box is centred on; absent keeps positions. */
  readonly at?: Point;
  /** Select the inserted roots, switching to the select tool when one is registered. Default true. */
  readonly select?: boolean;
}

/** `viewport.addShape` options. */
export interface AddShapeOptions {
  shape?: ShapeKind;
  size?: { w: number; h: number };
  position?: { x: number; y: number };
  strokeColor?: string;
  fillColor?: string;
  strokeWidth?: number;
}

export const MAX_PASTE_TEXT_CHARS = 10_000;
export const MAX_TEXT_FILE_BYTES = 40_000;
export const PASTE_TEXT_MAX_WIDTH = 400;
export const IMAGE_BOX = { w: 300, h: 200 } as const;

/** Escapes plain text into the line-broken HTML the text editor produces; `''` when blank. */
export function textHtmlFromPlain(text: string): string {
  const normalized = text.replace(/\r\n?/g, '\n').slice(0, MAX_PASTE_TEXT_CHARS);
  if (normalized.trim() === '') return '';
  return normalized.split('\n').map(escapePlainTextHtml).join('<br>');
}

/** The text tool's font size and colour, or null when it has none. */
export function textToolStyle(tool: Tool | undefined): { fontSize: number; color: string } | null {
  const o = tool?.getOptions?.();
  return o &&
    'fontSize' in o &&
    typeof o.fontSize === 'number' &&
    'color' in o &&
    typeof o.color === 'string'
    ? { fontSize: o.fontSize, color: o.color }
    : null;
}

export interface ContentInserterDeps {
  store: ElementStore;
  elementRegistry: ElementRegistry;
  getActiveLayerId: () => string;
  getTextStyle: () => { fontSize: number; color: string } | null;
  insertElements: (elements: CanvasElement[], anchor: Point) => string[];
  insertWhenIdle: (run: () => void) => void;
  transaction: (run: () => void) => void;
  switchToSelect: () => void;
  setSelection: (ids: string[]) => void;
  requestRender: () => void;
  /** A gesture or host transaction is open, or the viewport is gone: inserts resolve `[]`. */
  isBusy: () => boolean;
  assets?: AssetResolver;
  onImageError: (info: ImageErrorInfo) => void;
}

/** Turns pasted or dropped text, image files and imported elements into undoable inserts. */
export class ContentInserter {
  constructor(private readonly deps: ContentInserterDeps) {}

  addImage(src: string, position: Point, size: Size): string {
    const image = createImage({ position, size, src, layerId: this.deps.getActiveLayerId() });
    this.deps.transaction(() => this.deps.store.add(image));
    this.deps.requestRender();
    return image.id;
  }

  addShape(opts: AddShapeOptions, centred: (size: Size) => Point): string {
    const size = opts.size ?? { w: 100, h: 100 };
    const shape = createShape({
      position: opts.position ?? centred(size),
      size,
      shape: opts.shape,
      strokeColor: opts.strokeColor,
      strokeWidth: opts.strokeWidth,
      fillColor: opts.fillColor,
      layerId: this.deps.getActiveLayerId(),
    });
    this.deps.transaction(() => this.deps.store.add(shape));
    this.deps.setSelection([shape.id]);
    this.deps.requestRender();
    return shape.id;
  }

  insertText(text: string, anchor: Point, link?: string): string | null {
    const html = textHtmlFromPlain(text);
    if (html === '') return null;
    const { fontSize, color } = this.deps.getTextStyle() ?? { fontSize: 16, color: '#1a1a1a' };
    const w = Math.min(PASTE_TEXT_MAX_WIDTH, measureText(html, fontSize, null).w);
    const h = measureText(html, fontSize, w).h;
    const el = createText({
      position: { x: anchor.x - w / 2, y: anchor.y - h / 2 },
      size: { w, h },
      text: html,
      fontSize,
      color,
      wrap: true,
      autoResize: true,
      layerId: this.deps.getActiveLayerId(),
    });
    if (link !== undefined) el.link = link;
    this.deps.switchToSelect();
    this.deps.transaction(() => this.deps.store.add(el));
    this.deps.setSelection([el.id]);
    this.deps.requestRender();
    return el.id;
  }

  insertElements(elements: CanvasElement[], anchor: Point): void {
    if (!elements.some((el) => this.needsRehost(el))) {
      this.deps.insertElements(elements, anchor);
      return;
    }
    void this.rehostAll(elements).then((kept) =>
      this.deps.insertWhenIdle(() => this.deps.insertElements(kept, anchor)),
    );
  }

  async insertTemplate(
    elements: readonly CanvasElement[],
    options: InsertElementsOptions = {},
  ): Promise<string[]> {
    if (this.deps.isBusy()) return [];
    const registry = this.deps.elementRegistry;
    let kept = prepareTemplate(elements, registry);
    // Only await when needed, so a plain insert lands before the promise settles.
    if (kept.some((el) => this.needsRehost(el))) {
      kept = await this.rehostAll(kept);
      if (this.deps.isBusy()) return [];
    }
    // After parse and re-hosting, which both may leave elements out.
    const ids = new Set(kept.map((el) => el.id));
    for (const el of kept) {
      const target = el.link ? parseElementLink(el.link) : null;
      if (target !== null && !ids.has(target)) delete el.link;
    }
    const box = options.at ? getElementsBoundingBox(kept, registry) : null;
    const offset =
      options.at && box
        ? { x: options.at.x - (box.x + box.w / 2), y: options.at.y - (box.y + box.h / 2) }
        : { x: 0, y: 0 };
    // A non-finite offset shows up in every moved position.
    for (const el of kept) {
      offsetElement(el, offset);
      if (!hasFiniteCoordinates(el)) {
        throw new Error('Inserted elements must have finite coordinates');
      }
    }
    const roots = insertClones(
      kept,
      { x: 0, y: 0 },
      {
        store: this.deps.store,
        registry,
        layerId: this.deps.getActiveLayerId(),
        run: (mutate) => this.deps.transaction(mutate),
      },
    );
    if (options.select !== false && roots.length > 0) {
      this.deps.switchToSelect();
      this.deps.setSelection(roots);
    }
    this.deps.requestRender();
    return roots;
  }

  claimsFile(file: { name?: string; type: string }, kind: InsertKind): boolean {
    return (
      file.type.startsWith('image/') || isBoardFile(file) || (kind === 'drop' && isTextFile(file))
    );
  }

  insertFiles(files: readonly File[], anchor: Point, kind: InsertKind): boolean {
    const jobs = files
      .filter((file) => this.claimsFile(file, kind))
      .map((file) => this.fileJob(file, anchor, kind));
    if (jobs.length === 0) return false;
    void Promise.allSettled(jobs).then((results) =>
      this.deps.insertWhenIdle(() => {
        const ids = results.flatMap((result) =>
          result.status === 'fulfilled' ? result.value() : [],
        );
        if (ids.length === 0) return;
        this.deps.switchToSelect();
        this.deps.setSelection(ids);
      }),
    );
    return true;
  }

  // Classification order matches claimsFile: scene image, other image, board file, then text on drop.
  private async fileJob(file: File, anchor: Point, kind: InsertKind): Promise<() => string[]> {
    const registry = this.deps.elementRegistry;
    if (file.type.startsWith('image/')) {
      const state = isSceneImageFile(file) ? await readSceneFile(file, registry) : null;
      return state ? this.sceneJob(state, anchor) : this.imageJob(file, anchor, kind);
    }
    if (isBoardFile(file)) {
      const state = await readSceneFile(file, registry);
      return state ? this.sceneJob(state, anchor) : () => [];
    }
    const text = await file.slice(0, MAX_TEXT_FILE_BYTES).text();
    return () => {
      const id = this.insertText(text, anchor);
      return id === null ? [] : [id];
    };
  }

  // The file's layers, camera and plugin state stay out: elements land on the active layer.
  private async sceneJob(state: CanvasState, anchor: Point): Promise<() => string[]> {
    const hidden = new Set(state.layers?.filter((l) => l.visible === false).map((l) => l.id));
    const shown = state.elements.filter((el) => !hidden.has(el.layerId));
    // ownerId and audience belong to the source board's host, not this one.
    for (const el of shown) {
      for (const key of ['ownerId', 'audience']) Reflect.deleteProperty(el, key);
    }
    const kept = await this.rehostAll(shown);
    return () => this.deps.insertElements(kept, anchor);
  }

  private async imageJob(file: File, anchor: Point, kind: InsertKind): Promise<() => string[]> {
    const { assets } = this.deps;
    let src: string;
    try {
      src = assets ? (await assets.upload(file, { kind })).src : await readAsDataUrl(file);
    } catch (cause) {
      this.deps.onImageError({
        src: file.name,
        elementIds: [],
        cause,
        reason: assets ? 'upload' : 'load',
      });
      throw cause;
    }
    const topLeft = { x: anchor.x - IMAGE_BOX.w / 2, y: anchor.y - IMAGE_BOX.h / 2 };
    // A fresh size so the stored element never shares the constant.
    return () => [this.addImage(src, topLeft, { ...IMAGE_BOX })];
  }

  // With a resolver no inline image reaches synced state; without one, only tab-scoped blob: is unsafe.
  private needsRehost(el: CanvasElement): boolean {
    if (el.type !== 'image') return false;
    return (
      /^\s*blob:/i.test(el.src) || (this.deps.assets !== undefined && /^\s*data:/i.test(el.src))
    );
  }

  private async rehostAll(elements: CanvasElement[]): Promise<CanvasElement[]> {
    const results = await Promise.allSettled(elements.map((el) => this.rehost(el)));
    return results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
  }

  private async rehost(el: CanvasElement): Promise<CanvasElement> {
    if (el.type !== 'image' || !this.needsRehost(el)) return el;
    const { assets } = this.deps;
    try {
      const blob = await (await fetch(el.src)).blob();
      const src = assets
        ? (await assets.upload(new File([blob], 'image', { type: blob.type }), { kind: 'import' }))
            .src
        : await readAsDataUrl(blob);
      return { ...el, src };
    } catch (cause) {
      this.deps.onImageError({ src: el.src, elementIds: [el.id], cause, reason: 'upload' });
      throw cause;
    }
  }
}

function isFinitePoint(p: Point): boolean {
  return Number.isFinite(p.x) && Number.isFinite(p.y);
}

function hasFiniteCoordinates(el: CanvasElement): boolean {
  if (!isFinitePoint(el.position)) return false;
  if (el.type !== 'arrow') return true;
  return (
    isFinitePoint(el.from) &&
    isFinitePoint(el.to) &&
    (el.fixedSegments ?? []).every((segment) => Number.isFinite(segment.value))
  );
}

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('FileReader returned no data URL'));
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
