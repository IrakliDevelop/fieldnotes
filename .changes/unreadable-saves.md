# Saved libraries and boards that cannot be read are never overwritten

Packages: ui minor
Roadmap: N35

## Added

- `createLocalLibrary` takes `onError(error, reason)`, where `reason` is a `LocalLibraryErrorReason`:
  `newer-version`, `unreadable`, `read-failed` or `write-failed`. It is called once per reason until the
  next successful save.

## Changed

- `library.set(items)` saves the list together with what other tabs changed since the last read, so
  `library.items` can hold more than you passed. Two items with the same `id` are stored under two ids.
- While a library has a subscriber, it follows changes made in other tabs.

## Fixed

- A library saved by a newer version read as empty and the next change overwrote it. It is now left as it
  is, and changes stay in memory.
- A damaged library, or one with items this app cannot read, was overwritten by the next change. The old text
  is now copied to `<key>:unreadable` first. When that key already holds a different text, nothing is saved.
- One failed read of a library no longer leads to the stored list being replaced.
- Two open tabs dropped the items added in the other one.
- The playground replaced a saved board after a newer version, damaged data or one failed read. It now follows
  the same rules. Two tabs editing the same board still overwrite each other.

## Docs

- `packages/ui/README.md` and `website/content/docs/libraries.md`, where `createLocalLibrary` is described: replace
  "A stored value `parseLibrary` cannot read comes back as an empty list." with "A stored list from a newer
  version is never overwritten: the library starts empty and changes stay in memory. A damaged list, or one with
  items `parseLibrary` drops, is copied to `<key>:unreadable` before the first save. Pass `onError(error, reason)`
  to tell the user; the reasons are `newer-version`, `unreadable`, `read-failed` and `write-failed`. Images with
  a `blob:` source are not kept across a reload." and add "Changes from other tabs are merged by item id."
- `website/content/roadmap.md`, Built: Saved libraries survive a newer version, damaged data and two open tabs.
