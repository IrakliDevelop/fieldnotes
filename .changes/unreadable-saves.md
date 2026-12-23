# Saved libraries and boards that cannot be read are never overwritten

Packages: ui minor
Roadmap: N35

## Breaking

- `library.set(items)` merges with what other tabs changed since the last read; it no longer replaces the stored
  list. An unchanged item that another tab removed is dropped, an unchanged item that another tab changed takes
  its version, and items other tabs added are kept, so `set([])` may not leave an empty list. An item whose `id` is
  already taken gets the id `<id>~2`, `<id>~3` and so on. — Read `library.items`, or the list a subscriber gets,
  after `set` and do not reuse the list you passed. With one tab and unique ids nothing changes.

## Added

- `createLocalLibrary` takes `onError(error, reason)`, where `reason` is a `LocalLibraryErrorReason`:
  `newer-version`, `unreadable`, `read-failed` or `write-failed`. It is called once per reason until the
  next successful save. The first read reports before `createLocalLibrary` returns, so do not use the returned
  library in that call.
- While a library has a subscriber, it follows changes made in other tabs.

## Fixed

- A library saved by a newer version read as empty and the next change overwrote it. It is now left as it
  is, and changes stay in memory.
- A damaged library, or one with items this app cannot read, was overwritten by the next change. The old text
  is now copied to `<key>:unreadable` first. When that key already holds a different text,
  nothing is saved until the app removes it; Field Notes never clears it.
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
