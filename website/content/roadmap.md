# Roadmap

<!-- Built is in shipping order. Append a newly shipped item at the end; the page numbers the list and folds the oldest. -->

## Built

- Freehand pencil with pen pressure and stroke smoothing
- Eraser that splits a stroke or removes it whole
- Rectangles and ellipses with fill and stroke
- Sticky notes with editable text
- Standalone text with font size and alignment
- Images, placed by drag and drop or from code
- Arrows that bind to elements and carry labels
- Live HTML elements that pan, zoom and sit in layer order with the drawing
- Layers with visibility, locking and ordering
- Undo and redo
- Remappable keyboard shortcuts
- PNG and SVG export
- Save and load as JSON, with older saves migrated on load
- Autosave to IndexedDB, localStorage or memory
- Embedded boards that let a plain wheel and a one-finger swipe scroll the page
- React bindings: a canvas component and hooks
- Vue and Svelte bindings: a canvas component and helpers with the React hook names
- Angular bindings: a canvas component and signal helpers named after the React hooks, with `use` changed to `inject`
- Self-hosted WebSocket sync server, with Redis for persistence and fan-out across instances
- Tabletop package with square and hex grids, fog of war, measuring, area templates and per-turn movement tracking on token drags
- Parent and child elements with nested rectangular clipping across canvas, DOM, minimap, PNG and SVG export
- Camera constraints applied to camera mutations and animations
- A nightly Chromium performance gate that measures 24 scenarios on a 10,011-element board against checked-in budgets, with the numbers on the performance page
- Frames that group and clip elements
- Presentation mode that steps through frames fullscreen
- Laser pointer on the L key
- Command palette on Ctrl or ⌘+K to search and run actions
- Find text on the board: notes, text, arrow labels and frame titles, with the camera moved to the match
- Shortcuts help on the ? key, generated from the current bindings
- React props and hooks for autosave, export and load, camera control, shortcuts, element activation and presence
- Text inside shapes and arrow labels as text elements, with wrapping and auto-resize
- Elbow arrows that route around shapes
- Copying and pasting between boards, pasting text and links, and dropping board and text files on a board
- Links on elements that open from a badge or with ⌘/Ctrl+click
- PNG and SVG exports that reopen as the board they came from
- PDF export with one page per frame or one for the board, keeping element links, and SVG export with selectable text and embedded fonts
- Light, dark and system board themes with colour tokens, element colours adapted on the dark board, and exports that follow them
- A render loop that skips the pass over every element when nothing was added, removed or reordered, and hides off-screen sticky notes, text and HTML elements once instead of every frame
- Sync server limits for connections that stop reading and for elements per room, plus events, a health check, a deployment guide and a Dockerfile
- A ready-made editor interface in @fieldnotes/ui: toolbar, zoom bar, theme switch, format panel and layers panel, with components for React, Vue, Svelte and Angular
- Lasso selection, flipping the selection, setting the selection from code in every binding, a plain wheel that pans (Ctrl or ⌘ and the wheel zooms), and boards that stay sharp when the pixel density changes
- Keyboard navigation of the board, announcements for screen readers, reduced motion, focus rings and image alt text
- Translations: strings tables for the board and the editor interface that switch language while the board is open, and a board and editor interface that lay out right to left
- A library panel in @fieldnotes/ui: drag or tap saved items onto the board, add the selection as an item, and import Field Notes and Excalidraw libraries
- Undo in shared boards applies a whole step or nothing, and boards saved on a missing layer open again
- Saved libraries survive a newer version, damaged data and two open tabs
- Fog edits can be undone, loading a board updates everyone's fog, teleported tokens and frames take their arrows and contents along, and dragging a frame counts movement for the tokens inside
- Import of Mermaid flowcharts and sequence diagrams as editable shapes and arrows

## Next

- I'm fixing what a bug audit in December left: joining large rooms over slow connections, keyboard control inside a shadow root, and smaller bugs in tools, exports and panels.

## Not built yet

- Animated effects for tabletop tokens, starting with a teleport effect
