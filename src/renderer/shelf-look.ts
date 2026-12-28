const key = 'inkscene-shelf-look';
export const defaultShelfLook = { grid: false, paused: false, blur: 16, density: 42, groupSeries: true };
export type ShelfLook = typeof defaultShelfLook;

export function readShelfLook(): ShelfLook {
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? '{}');
    return {
      grid: !!stored.grid,
      paused: !!stored.paused,
      blur: stored.blur >= 0 && stored.blur <= 36 ? Number(stored.blur) : defaultShelfLook.blur,
      density: stored.density >= 20 && stored.density <= 90 ? Number(stored.density) : defaultShelfLook.density,
      groupSeries: typeof stored.groupSeries === 'boolean' ? stored.groupSeries : defaultShelfLook.groupSeries
    };
  } catch {
    return defaultShelfLook;
  }
}

export function saveShelfLook(look: ShelfLook) {
  try { localStorage.setItem(key, JSON.stringify(look)); } catch { /* session only */ }
}
