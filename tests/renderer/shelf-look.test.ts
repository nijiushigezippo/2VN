import { afterEach, expect, it, vi } from 'vitest';
import { defaultShelfLook, readShelfLook, saveShelfLook } from '../../src/renderer/shelf-look';

afterEach(() => vi.unstubAllGlobals());

it('opts earlier installations into series grouping without changing their layout or glass settings', () => {
  const prior = { grid: true, paused: true, blur: 0, density: 72 };
  const cache = new Map([['inkscene-shelf-look', JSON.stringify(prior)]]);
  vi.stubGlobal('localStorage', { getItem: cache.get.bind(cache), setItem: cache.set.bind(cache) });
  expect(readShelfLook()).toEqual({ ...prior, groupSeries: true });
  saveShelfLook({ ...readShelfLook(), groupSeries: false });
  expect(readShelfLook()).toEqual({ ...prior, groupSeries: false });
  saveShelfLook({ ...readShelfLook(), grid: false });
  expect(readShelfLook()).toEqual({ ...prior, grid: false, groupSeries: false });
});

it('keeps default grouping when the local preference is absent or damaged', () => {
  for (const raw of [null, 'null', '{', '{"groupSeries":"false"}']) {
    vi.stubGlobal('localStorage', { getItem: () => raw });
    expect(readShelfLook()).toEqual(defaultShelfLook);
  }
  vi.stubGlobal('localStorage', undefined);
  expect(readShelfLook().groupSeries).toBe(true);
  expect(() => saveShelfLook(defaultShelfLook)).not.toThrow();
});
