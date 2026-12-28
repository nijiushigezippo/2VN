import type { Project } from './schema';
import { dehydrateProjectAssets } from './asset-bundle';

export interface CheckpointTransfer {
  project: Record<string, unknown>;
  base?: string;
  assets: { id: string; dataUrl?: string; previous?: string }[];
}
export type WorkEntry = { key: string; name: string; updatedAt: string };
export type CheckpointReceipt = WorkEntry & { token: string };
export type AssetIndex = { token: string; ids: Map<string, string> };

// Keep a bounded index for one acknowledged revision. A missed reference causes a full retry.
export const INDEX_LIMIT = 128 * 1024 * 1024;
export function prepareCheckpoint(project: Project, index?: AssetIndex) {
  const data = dehydrateProjectAssets(project, index?.ids);
  const ids = new Map<string, string>();
  let size = 0;
  const assets = data.assets.map(({ id, dataUrl }) => {
    const previous = index?.ids.get(dataUrl);
    if ((size += dataUrl.length) <= INDEX_LIMIT) ids.set(dataUrl, id);
    return previous ? { id, previous } : { id, dataUrl };
  });
  const transfer: CheckpointTransfer = { project: data.project, assets, base: index?.token };
  return { ids, transfer };
}
