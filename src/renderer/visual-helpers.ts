import type { Character, Project, ReviewStatus, VisualAsset } from '@shared/schema';
import type { ExpressionType } from '@shared/constants';
import type { ImageTarget } from '@shared/bridge';
import { designCompletenessProblems } from '@shared/reading-quality';
import {
  getGenerationBlockReason,
  normalizePortraitEmotion,
  resolveApprovedBase,
  resolveApprovedReference
} from '@shared/visual-workflow';

export type AssetKindName = 'base' | 'front' | 'side' | 'back' | 'face' | 'expression' | 'pose';
export type ReferenceKind = 'base' | 'front' | 'side' | 'back' | 'face';
export type AssetTone = 'empty' | 'approved' | 'pending' | 'stale' | 'legacy' | 'rejected';

export const REVIEW_STATUS_LABELS: Record<ReviewStatus, string> = {
  unreviewed: '待审核',
  approved: '已批准',
  edited: '已编辑 · 待审核',
  rejected: '已拒绝'
};

export const REFERENCE_LABELS: Record<ReferenceKind, string> = {
  base: '基准立绘',
  front: '正面参考',
  side: '侧面参考',
  back: '背面参考',
  face: '面部特写'
};

export interface ReferenceOption {
  value: ReferenceKind;
  label: string;
  asset: VisualAsset;
}

export interface AssetReview {
  tone: AssetTone;
  label: string;
  detail: string;
}

export function isStyleApproved(project: Project): boolean {
  return project.visualStyle.status === 'approved';
}

export function isDesignApproved(character: Character): boolean {
  return character.visualDesign.status === 'approved';
}

export function styleApprovalProblem(project: Project): string | null {
  const style = project.visualStyle;
  if (!style.rendering.trim()) {
    return '视觉风格尚未填写“渲染方式”，不能批准。请先写明希望使用的画法（例如水彩、厚涂、3D 渲染等）。';
  }
  const meaningfulFields = ['genre', 'era', 'region', 'rendering', 'palette', 'lighting', 'texture', 'negativePrompt', 'notes'] as const;
  if (meaningfulFields.filter(field => style[field].trim().length > 0).length < 2) {
    return '风格内容过于空泛：除“渲染方式”外，请至少再填写题材、时代、地域、配色、光线、质感等任意一项，才能批准。';
  }
  return null;
}

export function styleGateReason(project: Project): string | null {
  if (!isStyleApproved(project)) {
    return project.visualStyle.status === 'rejected'
      ? '全书视觉风格已被拒绝；请先修改内容并重新批准。'
      : '需先在“全书风格”页批准视觉风格，之后才能提出角色设计或生成任何图像。';
  }
  if (!project.visualStyle.rendering.trim()) {
    return '已批准的视觉风格缺少“渲染方式”，请补充并重新批准。';
  }
  return null;
}

export function designGateReason(project: Project, character: Character): string | null {
  const styleReason = styleGateReason(project);
  if (styleReason) return styleReason;
  if (!isDesignApproved(character)) {
    return character.visualDesign.status === 'rejected'
      ? '该角色视觉设计已被拒绝；请修改后重新批准。'
      : '需先批准该角色的详细视觉设计，才能生成基准立绘或派生图。';
  }
  return null;
}

/** 与 approveCharacterDesign 的校验一致，避免按钮可点但提交后才报错。 */
export function designApprovalProblem(project: Project, character: Character): string | null {
  const styleReason = styleGateReason(project);
  if (styleReason) return styleReason;
  return designCompletenessProblems(character.visualDesign)[0] ?? null;
}

/**
 * 当前真正可用于派生和阅读的基准图。生成新候选图会先进入槽位待确认，
 * 已确认的旧基准会留在资产归档中继续生效；UI 与主进程共用此逻辑。
 */
export function currentBaseAsset(project: Project, character: Character): VisualAsset | null {
  return resolveApprovedBase(project, character);
}

export function baseGateReason(project: Project, character: Character): string | null {
  const designReason = designGateReason(project, character);
  if (designReason) return designReason;
  if (!currentBaseAsset(project, character)) {
    const base = character.basePortrait;
    if (!base) return '需先确认一张基准立绘，才能生成派生参考图、表情或姿态。';
    if (!base.meta) return '当前基准立绘是旧版图片（无审核记录）。请在角色页确认它，或重新生成/导入后确认。';
    if (base.meta.status !== 'approved') return '基准立绘尚未确认。请先审阅候选图并点击“确认当前基准”。';
    return '基准立绘对应的风格或设计版本已变更，已过期；请重新生成或导入新图后确认，不能把旧版本图片直接重新确认。';
  }
  return null;
}

/**
 * 与主进程/阅读器一致的当前已确认判定。
 * 三视图参考图按其自身类型与风格/设计版本生效；表情与姿态还要求当前基准图依赖。
 */
export function isAssetCurrentApproved(
  project: Project,
  character: Character,
  asset: VisualAsset | null | undefined,
  kind?: AssetKindName
): asset is VisualAsset {
  if (!asset?.meta) return false;
  const meta = asset.meta;
  if (meta.status !== 'approved') return false;
  if (meta.styleVersion !== project.visualStyle.version) return false;
  if (meta.designVersion !== character.visualDesign.version) return false;
  const base = resolveApprovedBase(project, character);
  if (kind === 'front' || kind === 'side' || kind === 'back' || kind === 'face') {
    if (resolveApprovedReference(project, character, kind)?.meta?.id !== meta.id) return false;
    return !!meta.baseId && !!base?.meta && base.meta.id === meta.baseId;
  }
  if (kind === 'expression' || kind === 'pose') {
    return !!meta.baseId && !!base?.meta && base.meta.id === meta.baseId &&
      !assetSourceProblem(project, character, asset);
  }
  return true;
}

/** 确认派生图片前，来源参考图仍须是当前已确认的基准或参考图（与主进程确认逻辑一致）。 */
export function assetSourceProblem(
  project: Project,
  character: Character,
  asset: VisualAsset | null | undefined
): string | null {
  const referenceId = asset?.meta?.referenceId;
  // Legacy images acquire their current dependency metadata on explicit confirmation.
  if (!asset?.meta) return null;
  if (!referenceId) {
    return '这张图没有记录来源参考图，无法核对来源是否仍已确认；请重新选择来源并生成/导入后，再人工确认。';
  }
  if (resolveApprovedBase(project, character)?.meta?.id === referenceId) return null;
  for (const kind of ['front', 'side', 'back', 'face'] as const) {
    if (resolveApprovedReference(project, character, kind)?.meta?.id === referenceId) return null;
  }
  return '这张图记录的来源参考图已被替换或未确认；请重新选择来源并生成/导入后，再人工确认。';
}

export function reviewAsset(
  project: Project,
  character: Character,
  asset: VisualAsset | null | undefined,
  kind?: AssetKindName
): AssetReview {
  if (!asset) {
    return { tone: 'empty', label: '未生成', detail: '该槽位还没有图片。' };
  }
  const meta = asset.meta;
  if (!meta) {
    return {
      tone: 'legacy',
      label: '旧版图片 · 未确认',
      detail: '旧版图片会继续在阅读器中显示，但没有版本审核记录，不能直接作为新流程的参考图。请重新生成、导入并确认。'
    };
  }
  if (meta.status === 'rejected') {
    return { tone: 'rejected', label: '已拒绝', detail: '这张候选图已被拒绝，不会用于阅读器或后续生成。' };
  }
  const versionStale =
    meta.styleVersion !== project.visualStyle.version ||
    meta.designVersion !== character.visualDesign.version;
  const isReferenceSlot = kind === 'front' || kind === 'side' || kind === 'back' || kind === 'face';
  const kindMissing = isReferenceSlot && (!meta.kind || meta.kind !== kind);
  const needsBase = isReferenceSlot || kind === 'expression' || kind === 'pose';
  const base = needsBase ? resolveApprovedBase(project, character) : null;
  const baseDependencyStale = needsBase && (!meta.baseId || !base?.meta || base.meta.id !== meta.baseId);
  const sourceProblem = (kind === 'expression' || kind === 'pose') ? assetSourceProblem(project, character, asset) : null;
  if (versionStale || kindMissing || baseDependencyStale || sourceProblem) {
    return {
      tone: 'stale',
      label: '已过期',
      detail: versionStale
        ? `图片记录于风格 v${meta.styleVersion} / 设计 v${meta.designVersion}，当前为风格 v${project.visualStyle.version} / 设计 v${character.visualDesign.version}。旧图仍保留，但需重新生成或确认。`
        : kindMissing
          ? `图片的类型记录与“${REFERENCE_LABELS[kind as ReferenceKind]}”槽位不一致，不能作为该槽位来源。`
          : sourceProblem ?? '这张图依赖的基准立绘已被替换，需重新生成或确认。'
    };
  }
  if (meta.status !== 'approved') {
    return {
      tone: 'pending',
      label: '候选待确认',
      detail: '候选图已附加到槽位，但尚未人工确认；阅读器和派生生成都不会使用它。'
    };
  }
  return { tone: 'approved', label: '已确认', detail: '图片已人工确认且版本与当前风格、设计一致。' };
}

/**
 * 可用作参考图编辑来源的全部已确认素材（含归档中仍生效的旧基准）。
 * resolveApprovedReference 已校验当前风格/设计版本、槽位类型，以及基准依赖；
 * 因此来源选择器与图片审核标签使用同一套“当前可用”判定。
 */
export function referenceOptions(project: Project, character: Character): ReferenceOption[] {
  const options: ReferenceOption[] = [];
  const base = resolveApprovedBase(project, character);
  if (base?.meta) {
    options.push({ value: 'base', label: REFERENCE_LABELS.base, asset: base });
  }
  for (const kind of ['front', 'side', 'back', 'face'] as const) {
    const asset = resolveApprovedReference(project, character, kind);
    if (asset) {
      options.push({ value: kind, label: REFERENCE_LABELS[kind], asset });
    }
  }
  return options;
}

export function pickReference(options: ReferenceOption[], preferred?: string): ReferenceKind | null {
  if (preferred && options.some(option => option.value === preferred)) return preferred as ReferenceKind;
  return options[0]?.value ?? null;
}

export function referenceGateReason(project: Project, character: Character, reference: ReferenceKind | null): string | null {
  const baseReason = baseGateReason(project, character);
  if (baseReason) return baseReason;
  if (!reference) {
    return '还没有已确认且版本一致的参考图可用；请先确认基准立绘或其他参考图。';
  }
  const option = referenceOptions(project, character).find(item => item.value === reference);
  if (!option) {
    return `所选来源“${REFERENCE_LABELS[reference]}”尚未确认或已过期；参考图编辑不会悄悄改用文生图，请重新确认该来源图。`;
  }
  return null;
}

/** 与主进程生成入口一致的阻塞原因；页面再补充服务商/浏览器条件。 */
export function targetGateReason(project: Project, target: ImageTarget): string | null {
  return getGenerationBlockReason(project, target);
}

export function combinedGate(...reasons: (string | null | undefined)[]): string | null {
  return reasons.find(reason => !!reason) ?? null;
}

export function inferTargetKind(target: ImageTarget): AssetKindName | null {
  if (target.type === 'scene') return null;
  if (target.kind) return target.kind;
  if (target.expression) return 'expression';
  return 'base';
}

export function expressionFromEmotion(emotion: string | null | undefined): ExpressionType {
  return normalizePortraitEmotion(emotion) ?? 'neutral';
}

export function paragraphPreview(project: Project, paragraphId: string, limit = 80): string {
  const paragraph = project.novel.paragraphs.find(item => item.id === paragraphId);
  const text = paragraph?.text ?? '';
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

export function targetLabel(kind: AssetKindName | null, expressionLabel?: string, poseLabel?: string): string {
  if (kind === 'base') return '基准立绘';
  if (kind === 'front') return '正面参考';
  if (kind === 'side') return '侧面参考';
  if (kind === 'back') return '背面参考';
  if (kind === 'face') return '面部特写';
  if (kind === 'expression') return `表情 · ${expressionLabel ?? ''}`.trim();
  if (kind === 'pose') return `姿态 · ${poseLabel ?? ''}`.trim();
  return '图像';
}

export function validateReadingPose(value: string): value is 'base' | 'standing' | 'sitting' | 'turning' {
  return value === 'base' || value === 'standing' || value === 'sitting' || value === 'turning';
}
