/** Mermaid text that cannot be imported; `line` and `column` are 1-based, `found` is the text there. */
export class MermaidError extends Error {
  override readonly name = 'MermaidError';

  constructor(
    message: string,
    readonly line: number,
    readonly column: number,
    readonly found: string,
  ) {
    super(message);
  }
}
