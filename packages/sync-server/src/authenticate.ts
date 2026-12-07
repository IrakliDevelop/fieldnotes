import type { IncomingMessage } from 'http';
import { readBearerSubprotocol } from '@fieldnotes/sync';
import type { AuthContext } from './auth-context';

export interface AuthInfo {
  req: IncomingMessage; // the raw WS upgrade request — read a token from req.url query or req.headers
  room: string;
  /**
   * Bearer token resolved by `readBearerToken(req)`: a `fieldnotes-bearer.<token>`
   * `Sec-WebSocket-Protocol` entry, else an `Authorization: Bearer` header, else the
   * `token` URL query parameter (legacy; URLs land in proxy logs). `undefined` when
   * none is present.
   */
  token?: string;
}

export interface AuthResult {
  userId: string;
  role?: string; // passed to the authorize and canRead hooks; nothing enforces it without a hook
  /** Server-only immutable JSON claims; never sent to clients. */
  readonly authContext?: AuthContext;
  /** Absolute Unix millisecond deadline for this socket. */
  readonly expiresAt?: number;
}

export type Authenticate = (info: AuthInfo) => AuthResult | null | Promise<AuthResult | null>;

/**
 * Resolves the bearer token of an upgrade request, preferring channels that stay
 * out of access logs: `Sec-WebSocket-Protocol` bearer entry, then
 * `Authorization: Bearer`, then the `token` query parameter.
 */
export function readBearerToken(req: IncomingMessage): string | undefined {
  const fromProtocol = readBearerSubprotocol(headerValue(req.headers['sec-websocket-protocol']));
  if (fromProtocol) return fromProtocol;
  const authorization = headerValue(req.headers['authorization']);
  if (authorization) {
    const match = /^Bearer\s+(\S+)$/i.exec(authorization.trim());
    if (match?.[1]) return match[1];
  }
  const query = parseRequestUrl(req)?.searchParams.get('token');
  return query || undefined;
}

/** The request target as a URL, or `null` when it does not parse (`//`, `//[/`). */
export function parseRequestUrl(req: IncomingMessage): URL | null {
  // Not `URL.parse`: it needs Node 22.1 and no package sets an engines floor.
  try {
    return new URL(req.url ?? '', 'http://localhost');
  } catch {
    return null;
  }
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value.join(',') : value;
}
