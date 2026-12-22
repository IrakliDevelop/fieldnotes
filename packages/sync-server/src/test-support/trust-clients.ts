import type { SyncHubOptions } from '../sync-hub';

/** The write hooks read filtering requires, set to admit every write and keep the client's tag. */
export const trustClients = {
  authorize: () => true,
  resolveAudience: ({ element }) => element.audience,
} satisfies SyncHubOptions;
