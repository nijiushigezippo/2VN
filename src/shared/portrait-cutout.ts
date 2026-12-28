import { mediaInfo } from './media-ref';
import { z } from 'zod';
import { IMAGE_MAX_FILE_SIZE_BYTES } from './constants';
import { isValidDataImageUrl } from './url-utils';

/**
 * Local portrait matting contract.
 *
 * `VisualAsset.dataUrl` always stays the canonical, original white-background
 * image used for generation/reference workflows. The optional `cutout` is a
 * display-only derivative bound to that exact source by a content fingerprint.
 */
export const PORTRAIT_CUTOUT_ALGORITHM_VERSION = 'portrait-cutout-v1';
export const PORTRAIT_CUTOUT_MODEL = 'birefnet-portrait';
/** Canonical managed filename; the official download URL basename is kept as a compatibility candidate. */
export const PORTRAIT_CUTOUT_MODEL_FILE = 'birefnet-portrait.onnx';
export const PORTRAIT_CUTOUT_MODEL_FILE_LEGACY = 'BiRefNet-portrait-epoch_150.onnx';
export const PORTRAIT_CUTOUT_MODEL_URL =
  'https://github.com/danielgatis/rembg/releases/download/v0.0.0/BiRefNet-portrait-epoch_150.onnx';
export const PORTRAIT_CUTOUT_MODEL_MD5 = 'c3a64a6abf20250d090cd055f12a3b67';
export const PORTRAIT_CUTOUT_MAX_BYTES = IMAGE_MAX_FILE_SIZE_BYTES;
export const PORTRAIT_CUTOUT_TIMEOUT_MS = 180_000;
export const PORTRAIT_CUTOUT_MAX_SOURCE_PIXELS = 40_000_000;
export const PORTRAIT_CUTOUT_MAX_CANVAS_PIXELS = 8_000_000;

/**
 * Normalized geometry of the transparent result. All content fields are
 * fractions of the output canvas (0..1). Keeping the geometry with the PNG lets
 * expressions reuse the base placement instead of independently over-cropping.
 */
export const CutoutGeometrySchema = z.object({
  sourceWidth: z.number().int().positive().max(100_000),
  sourceHeight: z.number().int().positive().max(100_000),
  canvasWidth: z.number().int().positive().max(8192),
  canvasHeight: z.number().int().positive().max(8192),
  contentLeft: z.number().min(0).max(1),
  contentTop: z.number().min(0).max(1),
  contentWidth: z.number().min(0).max(1),
  contentHeight: z.number().min(0).max(1)
}).strict().superRefine((geometry, context) => {
  const epsilon = 0.0001;
  if (geometry.contentLeft + geometry.contentWidth > 1 + epsilon) {
    context.addIssue({ code: 'custom', message: 'content bounds exceed canvas width' });
  }
  if (geometry.contentTop + geometry.contentHeight > 1 + epsilon) {
    context.addIssue({ code: 'custom', message: 'content bounds exceed canvas height' });
  }
  if (geometry.canvasWidth * geometry.canvasHeight > PORTRAIT_CUTOUT_MAX_CANVAS_PIXELS) {
    context.addIssue({ code: 'custom', message: 'cutout canvas is too large' });
  }
});
export type CutoutGeometry = z.infer<typeof CutoutGeometrySchema>;

export const PortraitCutoutSchema = z.object({
  /** RGBA PNG; only ever used for display. */
  dataUrl: z.string().refine(url => url.startsWith('data:image/png;base64,') || mediaInfo(url)?.mime === 'image/png'),
  /** `assetSourceFingerprint(asset.dataUrl)` of the canonical original. */
  sourceFingerprint: z.string().min(8).max(160),
  algorithmVersion: z.literal(PORTRAIT_CUTOUT_ALGORITHM_VERSION),
  model: z.literal(PORTRAIT_CUTOUT_MODEL),
  geometry: CutoutGeometrySchema
}).strict().superRefine((cutout, context) => {
  if (!isValidDataImageUrl(cutout.dataUrl, PORTRAIT_CUTOUT_MAX_BYTES)) {
    context.addIssue({ code: 'custom', message: 'cutout must be a valid PNG under the size limit' });
  }
});
export type PortraitCutout = z.infer<typeof PortraitCutoutSchema>;

export interface CutoutSourceAsset {
  dataUrl: string;
  cutout?: PortraitCutout | null;
}

// Preserve the exact v1 fingerprint. Both seeds share one pass over the source.
function finish53(h1: number, h2: number): number {
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** Fingerprint of the original data URL only; never of the processed derivative. */
export function assetSourceFingerprint(dataUrl: string): string {
  const ref = mediaInfo(dataUrl);
  if (ref) return ref.fingerprint;
  return fingerprintCharacters(dataUrl);
}

// Accept an ASCII buffer in the desktop worker to avoid slow random accesses to
// one-byte external strings in Electron. The renderer uses ordinary strings.
export function fingerprintCharacters(dataUrl: string | Uint8Array) {
  let a = 0xdeadbeef | 0, b = 0x41c6ce57, c = a ^ 1, d = b ^ 1;
  for (let i = 0; i < dataUrl.length; i++) {
    const code = typeof dataUrl === 'string' ? dataUrl.charCodeAt(i) : dataUrl[i];
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
    c = Math.imul(c ^ code, 2654435761);
    d = Math.imul(d ^ code, 1597334677);
  }
  return 'src1-' + dataUrl.length + '-' + finish53(a,b).toString(16).padStart(14,'0') + finish53(c,d).toString(16).padStart(14,'0');
}

// 同一张大立绘会在预取、审核和显示时反复校验。按资产弱引用复用摘要，替换原图即失效。
const sourceFingerprints = new WeakMap<CutoutSourceAsset, { dataUrl: string; fingerprint: string }>();
export function portraitSourceFingerprint(asset: CutoutSourceAsset): string {
  const cached = sourceFingerprints.get(asset);
  if (cached && cached.dataUrl === asset.dataUrl) return cached.fingerprint;
  const fingerprint = assetSourceFingerprint(asset.dataUrl);
  sourceFingerprints.set(asset, { dataUrl: asset.dataUrl, fingerprint });
  return fingerprint;
}

export function cutoutMatchesSource(cutout: PortraitCutout | null | undefined, dataUrl: string): cutout is PortraitCutout {
  return !!cutout && cutout.sourceFingerprint === assetSourceFingerprint(dataUrl);
}

/**
 * Accepts an untrusted candidate cutout only when it validates and belongs to
 * the supplied original image. Geometry is copied field-by-field; extra keys
 * from worker/import payloads are never spread into the project.
 */
export function sanitizePortraitCutout(dataUrl: string, candidate: unknown): PortraitCutout | undefined {
  const parsed = PortraitCutoutSchema.safeParse(candidate);
  if (!parsed.success) return undefined;
  if (!cutoutMatchesSource(parsed.data, dataUrl)) return undefined;
  return {
    dataUrl: parsed.data.dataUrl,
    sourceFingerprint: assetSourceFingerprint(dataUrl),
    algorithmVersion: PORTRAIT_CUTOUT_ALGORITHM_VERSION,
    model: PORTRAIT_CUTOUT_MODEL,
    geometry: { ...parsed.data.geometry }
  };
}

/** Validated transparent derivative for reader/studio previews; otherwise the original. */
export function getAssetDisplayDataUrl(asset: CutoutSourceAsset): string {
  if (asset.cutout && asset.cutout.sourceFingerprint === portraitSourceFingerprint(asset)) return asset.cutout.dataUrl;
  return asset.dataUrl;
}

/** Copy only a derivative that is still bound to this exact original. */
export function cloneBoundCutout(asset: CutoutSourceAsset): PortraitCutout | undefined {
  if (!cutoutMatchesSource(asset.cutout, asset.dataUrl)) return undefined;
  return {
    dataUrl: asset.cutout.dataUrl,
    sourceFingerprint: asset.cutout.sourceFingerprint,
    algorithmVersion: asset.cutout.algorithmVersion,
    model: asset.cutout.model,
    geometry: { ...asset.cutout.geometry }
  };
}

export function hasUsableCutout(asset: CutoutSourceAsset): boolean {
  return !!asset.cutout && asset.cutout.sourceFingerprint === portraitSourceFingerprint(asset);
}

export type CutoutTargetKind = 'base' | 'expression' | 'pose';

export interface PortraitCutoutRequestTarget {
  characterId: string;
  kind: CutoutTargetKind;
  slot: string | null;
}

/** Identifies a readable/approved portable asset without trusting renderer pixels. */
export interface OptimizePortraitResult {
  projectId: string;
  characterId: string;
  kind: CutoutTargetKind;
  slot: string | null;
  sourceFingerprint: string;
  cutout: PortraitCutout;
}

export interface PortraitCutoutTarget extends PortraitCutoutRequestTarget {
  sourceFingerprint: string;
}

export const PortraitCutoutTargetSchema = z.object({
  characterId: z.string().min(1).max(160),
  kind: z.enum(['base', 'expression', 'pose']),
  slot: z.string().min(1).max(80).nullable(),
  sourceFingerprint: z.string().min(8).max(160)
}).strict();
