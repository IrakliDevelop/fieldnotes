import { describe, it, expect } from 'vitest';
import { readToolStyle, toToolOptions } from './tool-style';

const map = { color: 'ink', strokeWidth: 'width' };

describe('tool style mapping', () => {
  it('readToolStyle reports only mapped keys whose option is set', () => {
    expect(readToolStyle({ ink: '#123456', width: undefined, opacity: 0.2 }, map)).toEqual({
      color: '#123456',
    });
  });

  it('toToolOptions renames supported keys and drops the rest', () => {
    expect(toToolOptions({ color: '#abcdef', strokeWidth: 3, fontSize: 12 }, map)).toEqual({
      ink: '#abcdef',
      width: 3,
    });
    expect(toToolOptions({ fontSize: 12 }, map)).toEqual({});
  });
});
