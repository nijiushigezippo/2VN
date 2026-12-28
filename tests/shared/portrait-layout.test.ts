import { expect, it } from 'vitest';
import { hasMultiplePortraitRegions } from '../../src/shared/portrait-layout';

it('rejects a sheet of disconnected busts while allowing a single portrait with small detached details', () => {
  const width = 120;
  const height = 120;
  const pixels = new Uint8Array(width * height * 4);
  const opaque = (left: number, top: number, w: number, h: number) => {
    for (let y = top; y < top + h; y++) {
      for (let x = left; x < left + w; x++) pixels[(y * width + x) * 4 + 3] = 255;
    }
  };
  const bust = (x: number, y: number) => {
    opaque(x + 8, y, 14, 18);
    opaque(x, y + 17, 30, 20);
  };
  bust(4, 10);
  opaque(36, 25, 2, 8);
  opaque(10, 50, 15, 7);
  expect(hasMultiplePortraitRegions(pixels, width, height)).toBe(false);
  bust(42, 10);
  bust(83, 11);
  bust(10, 60);
  expect(hasMultiplePortraitRegions(pixels, width, height)).toBe(true);
});
