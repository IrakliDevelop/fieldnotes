import { describe, expect, it } from 'vitest';
import * as ui from './index';

describe('@fieldnotes/ui exports', () => {
  it('exports only the intended runtime values', () => {
    expect(Object.keys(ui).sort()).toEqual([
      'DEFAULT_FILL_SWATCHES',
      'DEFAULT_SWATCHES',
      'DEFAULT_UI_STRINGS',
      'UI_STYLES',
      'createColorPicker',
      'createFormatPanel',
      'createIcon',
      'createThemeSwitch',
      'createToolbar',
      'createZoomBar',
      'defaultToolbarItems',
      'injectStyles',
      'mountEditor',
      'registerIcons',
    ]);
  });
});
