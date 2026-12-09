/** Why a message is spoken; decides how messages in one window combine. */
export type AnnouncementKind = 'selection' | 'tool' | 'result' | 'host';

/** Messages said within this window are spoken together. */
export const ANNOUNCE_DELAY_MS = 150;

interface Announcement {
  readonly message: string;
  readonly kind: AnnouncementKind;
}

/** Coalesces messages into one write to a polite live region. */
export class Announcer {
  private queue: Announcement[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  /** While isBusy() is true a due flush waits another ANNOUNCE_DELAY_MS. */
  constructor(
    private readonly region: HTMLElement,
    private readonly isBusy: () => boolean = () => false,
  ) {}

  /** Blank messages are ignored. */
  say(message: string, kind: AnnouncementKind): void {
    if (!message.trim()) return;
    if (kind === 'selection') this.queue = this.queue.filter((a) => a.kind !== 'selection');
    this.queue.push({ message, kind });
    this.timer ??= setTimeout(() => this.flush(), ANNOUNCE_DELAY_MS);
  }

  dispose(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.queue = [];
  }

  private flush(): void {
    if (this.isBusy()) {
      this.timer = setTimeout(() => this.flush(), ANNOUNCE_DELAY_MS);
      return;
    }
    this.timer = null;
    const hasResult = this.queue.some((a) => a.kind === 'result');
    const text = this.queue
      .filter((a) => !hasResult || a.kind !== 'selection')
      .map((a) => a.message)
      .join('. ');
    this.queue = [];
    // A changed node is what makes screen readers repeat the same words.
    this.region.textContent = text === this.region.textContent ? `${text}\u00A0` : text;
  }
}
