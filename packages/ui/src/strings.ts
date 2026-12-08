/** Labels the ui pieces show or announce. */
export interface UiStrings {
  toolbar: string;
  zoomBar: string;
  themeSwitch: string;
  themeLight: string;
  themeDark: string;
  themeSystem: string;
}

/** The English labels used when a host passes no `strings`. */
export const DEFAULT_UI_STRINGS: UiStrings = {
  toolbar: 'Tools',
  zoomBar: 'Zoom and history',
  themeSwitch: 'Theme',
  themeLight: 'Light theme',
  themeDark: 'Dark theme',
  themeSystem: 'System theme',
};
