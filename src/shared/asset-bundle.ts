import { MEDIA_PREFIX, mediaInfo } from './media-ref';
/**
 * 单文件项目 bundle 的纯数据层：把项目中的内嵌 data URL 提取为独立资产引用，
 * 打开时再还原。主进程负责真正的字节读写，这里只做可测试的清单转换。
 *
 * 设计目标：
 * - 项目 JSON 只保留元数据，不再被 200MB+ 的 base64 图片撑爆；
 * - 仍是一个文件，保持“项目可独立重开”的承诺；
 * - 原始图片字节原样保存，不重编码，避免破坏身份/抠像/揭露指纹。
 */

export const BUNDLE_MAGIC = 'INKSCENE-BUNDLE-1\n';
export const BUNDLE_VERSION = 1;

export interface BundleAssetEntry {
  /** manifest 内稳定引用 ID。 */
  id: string;
  mime: string;
  /** data URL 前缀之外的 base64 内容不需要；主进程读取时直接 base64。 */
  dataUrl: string;
}

export interface DehydratedBundle {
  /** 已把 dataUrl 替换为 bundleRef 的项目对象。 */
  project: Record<string, unknown>;
  assets: BundleAssetEntry[];
}

export interface BundleAssetRecord {
  id: string;
  mime: string;
  sha256: string;
  /** 相对资产区起点（manifest 之后）的字节偏移。 */
  offset: number;
  length: number;
}

export interface BundleManifest {
  version: number;
  project: Record<string, unknown>;
  assets: BundleAssetRecord[];
}

function isDataImage(value: unknown): value is string {
  return typeof value === 'string' && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value);
}

function mimeOf(dataUrl: string): string {
  return /^data:(image\/[a-z+]+);base64,/i.exec(dataUrl)?.[1].toLowerCase() ?? 'image/png';
}

/**
 * 深度遍历项目，把任一对象上的 `dataUrl` 图片替换为 `bundleRef`。
 * 按完整 data URL 去重，因此相同背景/抠像副本只写一次。
 */
export function dehydrateProjectAssets(project: unknown, known?: ReadonlyMap<string, unknown>): DehydratedBundle {
  const assets: BundleAssetEntry[] = [];
  const ids = new Map<string, string>();
  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(visit);
    if (!value || typeof value !== 'object') return value;
    const record = value as Record<string, unknown>;
    const dataUrl = record.dataUrl;
    const media = typeof dataUrl === 'string' && dataUrl.startsWith(MEDIA_PREFIX) ? mediaInfo(dataUrl) : undefined;
    if (typeof dataUrl === 'string' && dataUrl.startsWith(MEDIA_PREFIX) && !media) {
      throw new Error('图片资源引用已失效，请重新打开作品。');
    }
    if (typeof dataUrl === 'string' && (known?.has(dataUrl) || media || isDataImage(dataUrl))) {
      let id = ids.get(dataUrl);
      if (!id) {
        id = `asset-${assets.length}`;
        ids.set(dataUrl, id);
        assets.push({ id, mime: media?.mime ?? mimeOf(dataUrl), dataUrl });
      }
      const { dataUrl: _removed, ...rest } = record;
      const output: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(rest)) output[key] = visit(item);
      return { ...output, bundleRef: id };
    }
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(record)) output[key] = visit(item);
    return output;
  };
  return {
    project: visit(project) as Record<string, unknown>,
    assets
  };
}

/** 打开时把 bundleRef 换回 dataUrl；缺失引用直接失败，避免半加载项目。 */
export function hydrateProjectAssets(manifestProject: unknown, resolve: (id: string) => string): unknown {
  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(visit);
    if (!value || typeof value !== 'object') return value;
    const record = value as Record<string, unknown>;
    const ref = record.bundleRef;
    if (typeof ref === 'string') {
      const { bundleRef: _removed, ...rest } = record;
      const output: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(rest)) output[key] = visit(item);
      return { ...output, dataUrl: resolve(ref) };
    }
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(record)) output[key] = visit(item);
    return output;
  };
  return visit(manifestProject);
}

export function base64OfDataImage(dataUrl: string): { mime: string; base64: string } {
  const match = /^data:(image\/[a-z+]+);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(dataUrl);
  if (!match) throw new Error('资产不是有效的 base64 图片');
  return { mime: match[1].toLowerCase(), base64: match[2] };
}

export function dataUrlFromBase64(mime: string, base64: string): string {
  return `data:${mime};base64,${base64}`;
}
