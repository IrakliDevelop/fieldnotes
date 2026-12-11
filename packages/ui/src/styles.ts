/** The package stylesheet; `@fieldnotes/ui/styles.css` is written from it at build. */
export const UI_STYLES = `.fieldnotes-ui {
  --fieldnotes-ui-theme-surface: #ffffff;
  --fieldnotes-ui-theme-border: #e4e4e7;
  --fieldnotes-ui-theme-hover: #fafaf9;
  --fieldnotes-ui-theme-ink: #18181b;
  --fieldnotes-ui-theme-ink-muted: #71717a;
  --fieldnotes-ui-theme-accent: #e0e7ff;
  --fieldnotes-ui-theme-accent-ink: #3730a3;
  --fieldnotes-ui-theme-focus-ring: #3730a3;
  --fieldnotes-ui-theme-shadow: 0 1px 2px rgb(0 0 0 / 6%), 0 4px 16px rgb(0 0 0 / 8%);
  box-sizing: border-box;
  color: var(--fieldnotes-ui-ink, var(--fieldnotes-ui-theme-ink, #18181b));
  font: var(--fieldnotes-ui-font, 14px/1.4 system-ui, sans-serif);
}
.fieldnotes-ui[data-fieldnotes-theme='dark'],
.fieldnotes-ui[data-fieldnotes-theme='dark'] .fieldnotes-ui:not([data-fieldnotes-theme]) {
  --fieldnotes-ui-theme-surface: #2a2b30;
  --fieldnotes-ui-theme-border: #4b4b4b;
  --fieldnotes-ui-theme-hover: #3b3d42;
  --fieldnotes-ui-theme-ink: #e8eaed;
  --fieldnotes-ui-theme-ink-muted: #9aa0a6;
  --fieldnotes-ui-theme-accent: #1c3a5e;
  --fieldnotes-ui-theme-accent-ink: #a5b4fc;
  --fieldnotes-ui-theme-focus-ring: #a5b4fc;
  --fieldnotes-ui-theme-shadow: 0 1px 2px rgb(0 0 0 / 40%), 0 4px 16px rgb(0 0 0 / 50%);
}
.fieldnotes-ui-island {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px;
  background: var(--fieldnotes-ui-surface, var(--fieldnotes-ui-theme-surface, #ffffff));
  border: 1px solid var(--fieldnotes-ui-border, var(--fieldnotes-ui-theme-border, #e4e4e7));
  border-radius: var(--fieldnotes-ui-radius, 12px);
  box-shadow: var(--fieldnotes-ui-shadow, var(--fieldnotes-ui-theme-shadow, 0 1px 2px rgb(0 0 0 / 6%), 0 4px 16px rgb(0 0 0 / 8%)));
}
.fieldnotes-ui-button {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  min-width: 40px;
  min-height: 40px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--fieldnotes-ui-control-radius, 8px);
  background: transparent;
  color: var(--fieldnotes-ui-ink, var(--fieldnotes-ui-theme-ink, #18181b));
  font: inherit;
  cursor: pointer;
  transition: background-color 120ms;
}
.fieldnotes-ui-button:hover:not(:disabled) {
  background: var(--fieldnotes-ui-hover, var(--fieldnotes-ui-theme-hover, #fafaf9));
}
.fieldnotes-ui-button[aria-pressed='true'],
.fieldnotes-ui-button[aria-checked='true'],
.fieldnotes-ui-panel-toggles > .fieldnotes-ui-button[aria-expanded='true'] {
  background: var(--fieldnotes-ui-accent, var(--fieldnotes-ui-theme-accent, #e0e7ff));
  color: var(--fieldnotes-ui-accent-ink, var(--fieldnotes-ui-theme-accent-ink, #3730a3));
}
.fieldnotes-ui-button:disabled {
  opacity: 0.4;
  cursor: default;
}
.fieldnotes-ui-button:focus-visible {
  outline: 2px solid var(--fieldnotes-ui-focus-ring, var(--fieldnotes-ui-board-focus-ring, var(--fieldnotes-ui-theme-focus-ring, #3730a3)));
  outline-offset: 2px;
}
.fieldnotes-ui-button-label {
  margin-inline-start: 6px;
}
.fieldnotes-ui-key {
  position: absolute;
  inset-inline-end: 3px;
  bottom: 1px;
  font-size: 9px;
  color: var(--fieldnotes-ui-ink-muted, var(--fieldnotes-ui-theme-ink-muted, #71717a));
}
.fieldnotes-ui-separator {
  align-self: stretch;
  width: 1px;
  margin: 4px 2px;
  background: var(--fieldnotes-ui-border, var(--fieldnotes-ui-theme-border, #e4e4e7));
}
.fieldnotes-ui-toolbar {
  position: relative;
  max-width: 100%;
}
.fieldnotes-ui-toolbar-strip {
  display: flex;
  gap: 4px;
  min-width: 0;
  overflow-x: auto;
}
.fieldnotes-ui-flyout {
  position: absolute;
  z-index: 20;
}
.fieldnotes-ui-flyout[data-side='down'] {
  top: calc(100% + 8px);
}
.fieldnotes-ui-flyout[data-side='up'] {
  bottom: calc(100% + 8px);
}
.fieldnotes-ui-zoom-bar {
  font-variant-numeric: tabular-nums;
}
.fieldnotes-ui:dir(rtl) svg[data-icon='undo'],
.fieldnotes-ui:dir(rtl) svg[data-icon='redo'] {
  transform: scaleX(-1);
}
.fieldnotes-ui-editor {
  position: absolute;
  inset: 0;
  z-index: 2147483647;
  pointer-events: none;
}
.fieldnotes-ui-editor > .fieldnotes-ui-island {
  position: absolute;
  pointer-events: auto;
}
.fieldnotes-ui-editor > .fieldnotes-ui-toolbar {
  z-index: 2;
  width: max-content;
}
.fieldnotes-ui-editor > .fieldnotes-ui-format-panel,
.fieldnotes-ui-editor > .fieldnotes-ui-layers-panel,
.fieldnotes-ui-editor > .fieldnotes-ui-library-panel {
  z-index: 1;
}
.fieldnotes-ui-editor > .fieldnotes-ui-island[hidden],
.fieldnotes-ui-corner > .fieldnotes-ui-island[hidden],
.fieldnotes-ui-panel-toggles > .fieldnotes-ui-button[hidden] {
  display: none;
}
.fieldnotes-ui-corner {
  position: absolute;
  top: var(--fieldnotes-ui-gap, 12px);
  inset-inline-end: var(--fieldnotes-ui-gap, 12px);
  display: flex;
  gap: var(--fieldnotes-ui-gap, 12px);
  pointer-events: none;
}
.fieldnotes-ui-corner > .fieldnotes-ui-island {
  pointer-events: auto;
}
.fieldnotes-ui-editor[data-fieldnotes-ui-layout='wide'] > .fieldnotes-ui-toolbar {
  top: var(--fieldnotes-ui-gap, 12px);
  left: 50%;
  transform: translateX(-50%);
}
.fieldnotes-ui-editor[data-fieldnotes-ui-layout='wide'] > .fieldnotes-ui-zoom-bar {
  bottom: var(--fieldnotes-ui-gap, 12px);
  inset-inline-start: var(--fieldnotes-ui-gap, 12px);
}
.fieldnotes-ui-editor[data-fieldnotes-ui-layout='wide'] > .fieldnotes-ui-format-panel {
  top: calc(var(--fieldnotes-ui-gap, 12px) + 52px + var(--fieldnotes-ui-gap, 12px));
  inset-inline-start: var(--fieldnotes-ui-gap, 12px);
  max-height: calc(100% - 152px);
}
.fieldnotes-ui-editor[data-fieldnotes-ui-layout='wide'] > .fieldnotes-ui-layers-panel,
.fieldnotes-ui-editor[data-fieldnotes-ui-layout='wide'] > .fieldnotes-ui-library-panel {
  top: calc(var(--fieldnotes-ui-gap, 12px) + 52px + var(--fieldnotes-ui-gap, 12px));
  inset-inline-end: var(--fieldnotes-ui-gap, 12px);
  bottom: 164px;
}
.fieldnotes-ui-editor[data-fieldnotes-ui-layout='narrow'] > .fieldnotes-ui-toolbar,
.fieldnotes-ui-editor[data-fieldnotes-ui-layout='compact'] > .fieldnotes-ui-toolbar {
  inset-inline: 0;
  bottom: calc(var(--fieldnotes-ui-gap, 12px) + env(safe-area-inset-bottom));
  max-width: calc(100% - 2 * var(--fieldnotes-ui-gap, 12px));
  margin: 0 auto;
}
.fieldnotes-ui-editor[data-fieldnotes-ui-layout='narrow'] > .fieldnotes-ui-zoom-bar,
.fieldnotes-ui-editor[data-fieldnotes-ui-layout='compact'] > .fieldnotes-ui-zoom-bar {
  top: var(--fieldnotes-ui-gap, 12px);
  inset-inline-start: var(--fieldnotes-ui-gap, 12px);
}
.fieldnotes-ui-editor[data-fieldnotes-ui-layout='narrow'] .fieldnotes-ui-zoom-step,
.fieldnotes-ui-editor[data-fieldnotes-ui-layout='compact'] .fieldnotes-ui-zoom-step {
  display: none;
}
.fieldnotes-ui-editor[data-fieldnotes-ui-layout='narrow'] > .fieldnotes-ui-format-panel,
.fieldnotes-ui-editor[data-fieldnotes-ui-layout='narrow'] > .fieldnotes-ui-layers-panel,
.fieldnotes-ui-editor[data-fieldnotes-ui-layout='compact'] > .fieldnotes-ui-format-panel,
.fieldnotes-ui-editor[data-fieldnotes-ui-layout='compact'] > .fieldnotes-ui-layers-panel,
.fieldnotes-ui-editor[data-fieldnotes-ui-layout='narrow'] > .fieldnotes-ui-library-panel,
.fieldnotes-ui-editor[data-fieldnotes-ui-layout='compact'] > .fieldnotes-ui-library-panel {
  inset-inline: var(--fieldnotes-ui-gap, 12px);
  bottom: calc(76px + env(safe-area-inset-bottom));
  width: auto;
  max-height: 45%;
}
.fieldnotes-ui-editor[data-fieldnotes-ui-dragging]:not([data-fieldnotes-ui-layout='wide'])
  > .fieldnotes-ui-library-panel {
  visibility: hidden;
}
.fieldnotes-ui-editor[data-fieldnotes-ui-layout='compact'] > .fieldnotes-ui-corner {
  gap: 2px;
}
.fieldnotes-ui-panel {
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
  padding: 8px;
  overflow-y: auto;
}
.fieldnotes-ui-format-panel {
  width: var(--fieldnotes-ui-panel-width, 232px);
}
.fieldnotes-ui-format-panel[data-empty] {
  display: none;
}
.fieldnotes-ui-format-panel .fieldnotes-ui-field[hidden],
.fieldnotes-ui-format-panel .fieldnotes-ui-button[hidden] {
  display: none;
}
.fieldnotes-ui-layers-panel,
.fieldnotes-ui-library-panel {
  width: var(--fieldnotes-ui-layers-width, 300px);
}
.fieldnotes-ui-layers-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-inline-start: 8px;
  font-weight: 600;
}
.fieldnotes-ui-layers-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.fieldnotes-ui-layer-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px;
  padding: 4px;
  border-radius: var(--fieldnotes-ui-control-radius, 8px);
}
.fieldnotes-ui-layer-row[aria-current='true'] {
  background: var(--fieldnotes-ui-accent, var(--fieldnotes-ui-theme-accent, #e0e7ff));
}
.fieldnotes-ui-layer-row[data-drop='before'] {
  box-shadow: inset 0 2px 0 var(--fieldnotes-ui-accent-ink, var(--fieldnotes-ui-theme-accent-ink, #3730a3));
}
.fieldnotes-ui-layer-row[data-drop='after'] {
  box-shadow: inset 0 -2px 0 var(--fieldnotes-ui-accent-ink, var(--fieldnotes-ui-theme-accent-ink, #3730a3));
}
.fieldnotes-ui-layer-grip {
  touch-action: none;
  cursor: grab;
}
.fieldnotes-ui-layer-name,
.fieldnotes-ui-layer-name-input {
  flex: 1 0 calc(100% - 44px);
  min-width: 0;
  padding: 4px;
  font: inherit;
}
.fieldnotes-ui-layer-name {
  min-height: 32px;
  overflow: hidden;
  border: 0;
  border-radius: var(--fieldnotes-ui-control-radius, 8px);
  background: transparent;
  color: inherit;
  text-align: start;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}
.fieldnotes-ui-layer-name-input {
  border: 1px solid var(--fieldnotes-ui-border, var(--fieldnotes-ui-theme-border, #e4e4e7));
  border-radius: var(--fieldnotes-ui-control-radius, 8px);
  background: transparent;
  color: inherit;
}
.fieldnotes-ui-layer-name:focus-visible,
.fieldnotes-ui-layer-name-input:focus-visible,
.fieldnotes-ui-library-item:focus-visible {
  outline: 2px solid var(--fieldnotes-ui-focus-ring, var(--fieldnotes-ui-board-focus-ring, var(--fieldnotes-ui-theme-focus-ring, #3730a3)));
  outline-offset: 2px;
}
.fieldnotes-ui-library-header {
  display: flex;
  align-items: center;
  padding-inline-start: 8px;
  font-weight: 600;
}
.fieldnotes-ui-library-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(72px, 1fr));
  gap: 4px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.fieldnotes-ui-library-cell {
  position: relative;
}
.fieldnotes-ui-library-item {
  display: block;
  inline-size: 100%;
  aspect-ratio: 1;
  padding: 4px;
  border: 1px solid var(--fieldnotes-ui-border, var(--fieldnotes-ui-theme-border, #e4e4e7));
  border-radius: var(--fieldnotes-ui-control-radius, 8px);
  background: transparent;
  cursor: pointer;
  touch-action: pan-y;
  user-select: none;
  -webkit-touch-callout: none;
}
.fieldnotes-ui-library-thumb {
  display: block;
  inline-size: 100%;
  block-size: 100%;
  object-fit: contain;
  pointer-events: none;
}
/* Small enough to leave the cell's centre to the item, so a tap there inserts. */
.fieldnotes-ui-library-remove {
  position: absolute;
  inset-block-start: 4px;
  inset-inline-end: 4px;
  min-width: 0;
  min-height: 0;
  inline-size: 24px;
  block-size: 24px;
  padding: 0;
  border-radius: 4px;
  background: var(--fieldnotes-ui-surface, var(--fieldnotes-ui-theme-surface, #ffffff));
}
.fieldnotes-ui-library-remove > svg[data-icon='trash'] {
  inline-size: 16px;
  block-size: 16px;
}
.fieldnotes-ui-library-empty {
  margin: 0;
  padding-inline: 8px;
  color: var(--fieldnotes-ui-ink-muted, var(--fieldnotes-ui-theme-ink-muted, #71717a));
}
.fieldnotes-ui-field {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}
.fieldnotes-ui-field-label {
  flex: 1 0 auto;
  padding: 0 4px;
  color: var(--fieldnotes-ui-ink-muted, var(--fieldnotes-ui-theme-ink-muted, #71717a));
  font-size: 12px;
}
.fieldnotes-ui-mixed {
  padding: 0 4px;
  color: var(--fieldnotes-ui-ink-muted, var(--fieldnotes-ui-theme-ink-muted, #71717a));
  font-size: 12px;
  font-style: italic;
}
.fieldnotes-ui-field-body {
  display: flex;
  flex: 1 0 100%;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}
.fieldnotes-ui-slider {
  flex: 1;
  min-width: 60px;
  accent-color: var(--fieldnotes-ui-accent-ink, var(--fieldnotes-ui-theme-accent-ink, #3730a3));
}
.fieldnotes-ui-number {
  width: 72px;
  padding: 4px 8px;
  border: 1px solid var(--fieldnotes-ui-border, var(--fieldnotes-ui-theme-border, #e4e4e7));
  border-radius: var(--fieldnotes-ui-control-radius, 8px);
  background: transparent;
  color: inherit;
  font: inherit;
}
.fieldnotes-ui-slider:focus-visible,
.fieldnotes-ui-number:focus-visible {
  outline: 2px solid var(--fieldnotes-ui-focus-ring, var(--fieldnotes-ui-board-focus-ring, var(--fieldnotes-ui-theme-focus-ring, #3730a3)));
  outline-offset: 2px;
}
.fieldnotes-ui-choices {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.fieldnotes-ui-swatch {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--fieldnotes-ui-control-radius, 8px);
  background: transparent;
  cursor: pointer;
}
.fieldnotes-ui-swatch[aria-pressed='true'] {
  border-color: var(--fieldnotes-ui-accent-ink, var(--fieldnotes-ui-theme-accent-ink, #3730a3));
}
.fieldnotes-ui-swatch:focus-visible,
.fieldnotes-ui-swatch:focus-within,
.fieldnotes-ui-hex:focus-visible,
.fieldnotes-ui-alt:focus-visible {
  outline: 2px solid var(--fieldnotes-ui-focus-ring, var(--fieldnotes-ui-board-focus-ring, var(--fieldnotes-ui-theme-focus-ring, #3730a3)));
  outline-offset: 2px;
}
.fieldnotes-ui-swatch-chip {
  width: 20px;
  height: 20px;
  border: 1px solid var(--fieldnotes-ui-border, var(--fieldnotes-ui-theme-border, #e4e4e7));
  border-radius: 50%;
}
.fieldnotes-ui-swatch-none .fieldnotes-ui-swatch-chip {
  background: linear-gradient(135deg, transparent 45%, var(--fieldnotes-ui-ink-muted, var(--fieldnotes-ui-theme-ink-muted, #71717a)) 45% 55%, transparent 55%);
}
.fieldnotes-ui-color-input {
  width: 100%;
  height: 100%;
  padding: 2px;
  border: 0;
  background: transparent;
  cursor: pointer;
}
.fieldnotes-ui-hex {
  width: 84px;
  padding: 4px 8px;
  border: 1px solid var(--fieldnotes-ui-border, var(--fieldnotes-ui-theme-border, #e4e4e7));
  border-radius: var(--fieldnotes-ui-control-radius, 8px);
  background: transparent;
  color: inherit;
  font: inherit;
  font-variant-numeric: tabular-nums;
}
.fieldnotes-ui-alt {
  box-sizing: border-box;
  width: 100%;
  padding: 4px 8px;
  border: 1px solid var(--fieldnotes-ui-border, var(--fieldnotes-ui-theme-border, #e4e4e7));
  border-radius: var(--fieldnotes-ui-control-radius, 8px);
  background: transparent;
  color: inherit;
  font: inherit;
  resize: vertical;
}
@media (pointer: coarse) {
  .fieldnotes-ui-slider,
  .fieldnotes-ui-number {
    min-height: 40px;
  }
  .fieldnotes-ui-swatch {
    width: 40px;
    height: 40px;
  }
  .fieldnotes-ui-hex,
  .fieldnotes-ui-layer-row,
  .fieldnotes-ui-layer-name {
    min-height: 40px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .fieldnotes-ui:not([data-fieldnotes-motion='full']) .fieldnotes-ui-button {
    transition: none;
  }
}
.fieldnotes-ui[data-fieldnotes-motion='reduced'] .fieldnotes-ui-button {
  transition: none;
}
`;
