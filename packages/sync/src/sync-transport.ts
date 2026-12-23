export interface SyncTransport {
  send(message: string): void;
  onMessage(handler: (message: string) => void): () => void;
  onReconnect?(handler: () => void): () => void; // OPTIONAL — fired after a successful re-open
  /** OPTIONAL — fired on every unintended socket close; a transport that reports it must fire `onReconnect` after a later re-open. */
  onClose?(handler: () => void): () => void;
  close(): void;
}
