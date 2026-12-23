import type { Layer as LayerDefinition } from '@fieldnotes/core';
import type { LayerRecord, SyncElement, SyncOp } from '@fieldnotes/sync';

export type OwnedElement = SyncElement;

export interface AuthorizeContext {
  userId?: string;
  role?: string;
  room: string;
  op: SyncOp;
  currentElement?: OwnedElement;
}

/** Authorizes element writes; a throw denies that op, corrects the sender and is reported as an `error` event. */
export type Authorize = (ctx: AuthorizeContext) => boolean | Promise<boolean>;

export interface AuthorizeLayerContext {
  userId?: string;
  role?: string;
  room: string;
  op: Extract<SyncOp, { kind: 'layer-upsert' | 'layer-remove' }>;
  /** The hub's current record for the target layer, tombstones included. */
  currentRecord?: LayerRecord;
}

/**
 * Authorizes layer-definition edits. Without a hook every room member may
 * edit the layer definitions `canReadLayer` lets it read. A denied edit is answered with an authoritative
 * hub correction to the sender only, so the sender's local ledger converges
 * back to the room state. A throw denies that op, corrects the sender and is reported as an
 * `error` event.
 */
export type AuthorizeLayer = (ctx: AuthorizeLayerContext) => boolean | Promise<boolean>;

export interface ReadContext {
  userId?: string;
  role?: string;
  room: string;
  audience: string | undefined;
}

/** Decides whether a viewer may receive elements with `audience`; a throw denies. */
export type CanRead = (ctx: ReadContext) => boolean;

/** Decides whether a viewer may receive a layer definition, live, in snapshots and in corrections; a throw denies. */
export type CanReadLayer = (ctx: {
  userId: string | undefined;
  role: string | undefined;
  room: string;
  layer: LayerDefinition;
}) => boolean;

/** Resolves the audience of one client presence frame on the origin instance; `undefined` means everyone, a throw drops the frame. */
export type ResolvePresenceAudience = (ctx: {
  userId: string | undefined;
  role: string | undefined;
  room: string;
  lane: string;
  data: unknown;
}) => string | undefined;

/** Decides whether an image `src` that passed the built-in scheme check may be stored; a throw refuses it. */
export type AllowImageSrc = (ctx: {
  src: string;
  userId: string | undefined;
  role: string | undefined;
  room: string;
}) => boolean;

export interface OwnerReadContext {
  userId?: string;
  role?: string;
  room: string;
}

/**
 * Decides whether a viewer may see the server-stamped `ownerId` on elements it
 * receives (live ops, snapshots and corrections). Without a hook `ownerId` is
 * stripped from every outbound frame; it stays in the backend for `authorize`.
 */
export type CanReadOwnerId = (ctx: OwnerReadContext) => boolean;

export interface ResolveAudienceContext {
  userId?: string;
  role?: string;
  room: string;
  /** The incoming element as the client sent it, client-asserted `audience` included. */
  element: SyncElement;
  /** The hub's stored element for the same id, if any. */
  currentElement?: OwnedElement;
}

/**
 * Decides the authoritative `audience` of an upserted element. The returned
 * value replaces whatever the client asserted (`undefined` clears the field)
 * before `authorize`, storage and relay, so a client can neither hide content
 * by tagging it nor reveal content by retagging it. Required with `canRead`.
 * A throw, a returned promise or other non-string denies that op, corrects the
 * sender and is reported as an `error` event.
 */
export type ResolveAudience = (ctx: ResolveAudienceContext) => string | undefined;
