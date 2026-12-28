/** Run on a small image so validation cost is independent of generation resolution. */
export const PORTRAIT_LAYOUT_SAMPLE_SIZE = 192;
export const MULTIPLE_PORTRAITS_MESSAGE = '立绘抠图检测到多个分离的人像区域。请重新生成单人半身立绘。';

type Region = { area: number; left: number; right: number; top: number; bottom: number };

/**
 * Detect a montage of separate silhouettes in an RGBA/BGRA cutout. Compare
 * regions to the main silhouette to ignore isolated specks, hair and small props.
 */
export function hasMultiplePortraitRegions(pixels: Uint8Array | Uint8ClampedArray, width: number, height: number): boolean {
  const foreground = new Uint8Array(width * height);
  for (let index = 0; index < foreground.length; index++) {
    foreground[index] = pixels[index * 4 + 3] >= 128 ? 1 : 0;
  }
  const regions: Region[] = [];
  const queue = new Int32Array(foreground.length);
  for (let seed = 0; seed < foreground.length; seed++) {
    if (!foreground[seed]) continue;
    const region = { area: 0, left: width, right: 0, top: height, bottom: 0 };
    let head = 0;
    let length = 1;
    queue[0] = seed;
    foreground[seed] = 0;
    while (head < length) {
      const index = queue[head++];
      const x = index % width;
      const y = Math.floor(index / width);
      region.left = Math.min(region.left, x);
      region.right = Math.max(region.right, x + 1);
      region.top = Math.min(region.top, y);
      region.bottom = Math.max(region.bottom, y + 1);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const neighbor = index + dy * width + dx;
          if (x + dx >= 0 && x + dx < width && foreground[neighbor]) {
            foreground[neighbor] = 0;
            queue[length++] = neighbor;
          }
        }
      }
    }
    region.area = length;
    if (region.area >= Math.max(12, foreground.length * 0.008)) regions.push(region);
  }
  if (regions.length < 2) return false;
  regions.sort((a, b) => b.area - a.area);
  const [main, ...others] = regions;
  return others.some(region =>
    region.area >= main.area * 0.22 &&
    region.right - region.left >= (main.right - main.left) * 0.40 &&
    region.bottom - region.top >= (main.bottom - main.top) * 0.45 &&
    (region.left >= main.right || main.left >= region.right ||
      region.top >= main.bottom || main.top >= region.bottom));
}
