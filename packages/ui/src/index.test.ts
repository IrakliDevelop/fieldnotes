import { describe, expect, expectTypeOf, it } from 'vitest';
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
      'createLayersPanel',
      'createLibraryPanel',
      'createLocalLibrary',
      'createThemeSwitch',
      'createToolbar',
      'createZoomBar',
      'defaultToolbarItems',
      'injectStyles',
      'mountEditor',
      'registerIcons',
    ]);
  });

  it('exports the format section types', () => {
    expectTypeOf<ui.FormatSection['when']>().parameter(0).toEqualTypeOf<ui.FormatContext>();
  });
});
