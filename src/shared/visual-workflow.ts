import { mediaInfo } from './media-ref';
import type {
  Character,
  Scene,
  Project,
  VisualAsset,
  VisualAssetMeta,
  VisualDesign,
  VisualStyle,
  VisualStyleProposal,
  CharacterDesignProposal,
  ImageTarget,
  AssetKind,
  PoseType,
  ReferenceSlot,
  ArchivedAsset
} from './schema';
import {
  VisualStyleSchema,
  VisualDesignSchema,
  VisualAssetSchema,
  ArchivedAssetSchema,
  ImageTargetSchema
} from './schema';
import {
  CHARACTER_PORTRAIT_EXPRESSIONS,
  POSE_TYPES,
  REFERENCE_SLOTS,
  type ExpressionType
} from './constants';
import {
  ASSET_KIND_LABELS,
  EXPRESSION_LABELS,
  POSE_LABELS,
  REFERENCE_LABELS
} from './prompts';
import { isValidDataImageUrl } from './url-utils';
import { deriveBackgroundIdentity, legacyBackgroundIdentity } from './background-reuse';
import { worldSource } from './worldbible';
import { sceneAssetIssue } from './scene-asset-quality';
import { cgReferencesChanged } from './cg-references';
import { characterPortraitDescription, LEGACY_PORTRAIT_FIELDS, designCompletenessProblems, describesAlternatePortraitStates, singlePortraitDesignProblem } from './reading-quality';
import {
  type OptimizePortraitResult,
  type CutoutTargetKind,
  assetSourceFingerprint,
  portraitSourceFingerprint,
  cloneBoundCutout,
  sanitizePortraitCutout
} from './portrait-cutout';
import {
  effectiveSceneBackgroundPrompt,
  environmentCompletenessProblems,
  environmentContaminationProblems,
  environmentUiContaminationProblems,
  projectedSceneStoredPrompt,
  sceneBackgroundKeyDigest,
  scenePromptContaminationProblems,
  scenePromptUiContaminationProblems
} from './scene-environment';
import {
  IMAGE_PROMPT_TEMPLATE_VERSION,
  appendNegativeSegments,
  assertValidImagePromptSpec,
  formatCamera,
  inspectUiContamination,
  joinPromptSegments,
  projectEmptyBackground,
  resolveStyleAliasForType,
  validateImagePromptSpec,
  type CameraInput,
  type ImagePromptSpec,
  type ImagePromptType
} from './image-prompt';

const STYLE_CONTENT_FIELDS = [
  'genre', 'era', 'region', 'rendering', 'palette', 'lighting',
  'texture', 'negativePrompt', 'notes', 'evidenceParagraphIds', 'sourceDescription'
] as const;

const DESIGN_CONTENT_FIELDS = [
  'portraitPrompt', ...LEGACY_PORTRAIT_FIELDS, 'avoid', 'designNotes'
] as const;

const DERIVED_KINDS: AssetKind[] = ['front', 'side', 'back', 'face', 'expression', 'pose'];

/**
 * 图片请求的唯一字段白名单。只允许会改变画面的可渲染描述进入 provider；
 * notes/designNotes、证据、来源说明、状态、版本、资产 ID 等审核或审计数据一律不序列化。
 * avoid 与 negativePrompt 是用户明确声明的负向意图，按独立边界保留。
 */
export const IMAGE_STYLE_PROMPT_FIELDS = [
  'genre', 'era', 'region', 'rendering', 'palette', 'lighting', 'texture'
] as const;
export const IMAGE_NEGATIVE_PROMPT_FIELDS = ['negativePrompt'] as const;
export type NormalizedTarget = ImageTarget & { kind: AssetKind };

function nowIso(): string {
  return new Date().toISOString();
}

function touch(project: Project): Project {
  return { ...project, updatedAt: nowIso() };
}

function cloneAsset(asset: VisualAsset): VisualAsset {
  const copy: VisualAsset = { dataUrl: asset.dataUrl };
  const cutout = cloneBoundCutout(asset);
  if (cutout) copy.cutout = cutout;
  if (asset.camera) copy.camera = { ...asset.camera };
  if (asset.meta) copy.meta = { ...asset.meta };
  return copy;
}

function cloneCharacter(character: Character): Character {
  return {
    ...character,
    appearanceFacts: character.appearanceFacts.map(fact => ({
      ...fact,
      evidenceParagraphIds: [...fact.evidenceParagraphIds]
    })),
    visualDesign: { ...character.visualDesign },
    referenceImages: { ...character.referenceImages },
    posePortraits: { ...character.posePortraits },
    expressionPortraits: { ...character.expressionPortraits },
    assetArchive: character.assetArchive.map(entry => ({
      ...entry,
      asset: cloneAsset(entry.asset)
    }))
  };
}

function withCharacter(project: Project, characterId: string, update: (character: Character) => Character): Project {
  const index = project.characters.findIndex(item => item.id === characterId);
  if (index < 0) throw new Error(`角色不存在：${characterId}`);
  const characters = project.characters.slice();
  characters[index] = update(cloneCharacter(project.characters[index]));
  return touch({ ...project, characters });
}

function stableHash(input: string): string {
  let hash = 2166136261;
  for (let index = 0; index < input.length; index++) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * 只把审核说明（notes）纳入提案上下文摘要：用现有 stableHash 对完整备注做固定大小摘要。
 * 会影响图片/证据的字段都有版本号保护，notes 是唯一“改了也不涨版本”的审核内容，
 * 因此需要额外令牌防止旧提案覆盖新备注。摘要覆盖整段备注（不截断、不取首尾），
 * 令牌长度固定，只用于前后比对，不进入项目存储或图片提示词。
 */
function reviewNotesDigest(value: unknown): string {
  return stableHash(typeof value === 'string' ? value : '');
}

function reviewContextDigest(scope: 'style' | 'design', context: Record<string, string>): string {
  return `proposal-${scope}-v1-${stableHash(JSON.stringify(context))}`;
}

/** 风格提案生成/应用两端的审核上下文令牌：仅基于当时快照全书风格 notes 的完整摘要。 */
export function styleProposalContextToken(project: Project): string {
  return reviewContextDigest('style', { styleNotes: reviewNotesDigest(project.visualStyle.notes) });
}

/** 设计提案生成/应用两端的审核上下文令牌：风格 notes + 目标角色 designNotes 的完整摘要。 */
export function designProposalContextToken(project: Project, characterId: string): string {
  const character = project.characters.find(item => item.id === characterId);
  if (!character) throw new Error(`角色不存在：${characterId}`);
  return reviewContextDigest('design', {
    styleNotes: reviewNotesDigest(project.visualStyle.notes),
    designNotes: reviewNotesDigest(character.visualDesign.designNotes)
  });
}

function assetId(params: {
  kind: AssetKind;
  slot: string | null;
  dataUrl: string;
  styleVersion: number;
  designVersion: number;
  baseId: string | null;
  referenceId: string | null;
}): string {
  const content = [
    params.kind,
    params.slot ?? '-',
    mediaInfo(params.dataUrl)?.hash ?? params.dataUrl,
    String(params.styleVersion),
    String(params.designVersion),
    params.baseId ?? '-',
    params.referenceId ?? '-'
  ].join('|');
  return `asset-${params.kind}-${stableHash(content)}`;
}

function meaningfulStyleContentCount(style: Pick<VisualStyle, typeof STYLE_CONTENT_FIELDS[number]>) {
  return STYLE_CONTENT_FIELDS
    .filter(field => field !== 'evidenceParagraphIds' && field !== 'sourceDescription' && field !== 'notes')
    .filter(field => {
      const value = style[field as keyof typeof style];
      return typeof value === 'string' && value.trim().length > 0;
    }).length;
}

function changedStyleContent(before: VisualStyle, after: VisualStyle): boolean {
  if (JSON.stringify(before.evidenceParagraphIds) !== JSON.stringify(after.evidenceParagraphIds)) return true;
  return STYLE_CONTENT_FIELDS
    .filter(field => field !== 'evidenceParagraphIds')
    .some(field => String(before[field]).trim() !== String(after[field]).trim());
}

/** 除 notes 外的审核内容；用于区分“仅记录说明”与真正会影响图片/证据的编辑。 */
function changedStyleContentExceptNotes(before: VisualStyle, after: VisualStyle): boolean {
  if (JSON.stringify(before.evidenceParagraphIds) !== JSON.stringify(after.evidenceParagraphIds)) return true;
  return STYLE_CONTENT_FIELDS
    .filter(field => field !== 'evidenceParagraphIds' && field !== 'notes')
    .some(field => String(before[field]).trim() !== String(after[field]).trim());
}

function changedDesignContent(before: VisualDesign, after: VisualDesign): boolean {
  return changedDesignContentExceptNotes(before, after) || before.designNotes.trim() !== after.designNotes.trim();
}

function changedDesignContentExceptNotes(before: VisualDesign, after: VisualDesign): boolean {
  return characterPortraitDescription(before) !== characterPortraitDescription(after) || negativeDesign(before) !== negativeDesign(after);
}

function validateEvidenceIds(project: Project, ids: string[]): void {
  const known = new Set(project.novel.paragraphs.map(paragraph => paragraph.id));
  for (const id of ids) {
    if (!known.has(id)) throw new Error(`视觉风格证据引用了未知段落：${id}`);
  }
}

export function normalizeImageTarget(raw: ImageTarget): NormalizedTarget {
  const target = ImageTargetSchema.parse(raw);
  const explicitKind = target.kind;
  if (target.type === 'scene') {
    if (target.expression || target.pose || target.reference) {
      throw new Error('场景生成不支持表情、姿态或参考图参数');
    }
    if (explicitKind && explicitKind !== 'base') throw new Error('场景生成只支持 base 目标');
    return { ...target, kind: 'base' };
  }
  const kind: AssetKind = explicitKind ?? (target.expression ? 'expression' : 'base');
  if (kind === 'expression') {
    if (!target.expression) throw new Error('表情生成必须指定表情');
    if (target.pose) throw new Error('表情生成不能同时指定姿态');
  } else if (target.expression) {
    throw new Error(`目标类型 ${kind} 不能指定表情`);
  }
  if (kind === 'pose') {
    if (!target.pose) throw new Error('姿态生成必须指定姿态');
  } else if (target.pose) {
    throw new Error(`目标类型 ${kind} 不能指定姿态`);
  }
  if (kind === 'base') {
    if (target.reference) throw new Error('基准图生成不使用参考图');
  } else if (kind !== 'expression' && kind !== 'pose' && !(kind in REFERENCE_LABELS)) {
    throw new Error(`未知生成目标类型：${kind}`);
  }
  return { ...target, kind };
}

function resolveKindSlot(target: NormalizedTarget, slot?: string | null): string | null {
  const kind = target.kind;
  if (kind === 'base') {
    if (slot) throw new Error('基准图不接受槽位参数');
    return null;
  }
  if (kind === 'expression') {
    if (!slot || !(CHARACTER_PORTRAIT_EXPRESSIONS as readonly string[]).includes(slot)) {
      throw new Error('表情资产必须指定有效的表情槽位');
    }
    return slot;
  }
  if (kind === 'pose') {
    if (!slot || !(POSE_TYPES as readonly string[]).includes(slot)) {
      throw new Error('姿态资产必须指定有效的姿态槽位');
    }
    return slot;
  }
  if (!(REFERENCE_SLOTS as readonly string[]).includes(kind)) {
    throw new Error(`未知资产类型：${kind}`);
  }
  if (slot && slot !== kind) throw new Error(`${kind} 参考图槽位必须与资产类型一致`);
  return kind;
}

function assetInSlot(character: Character, kind: AssetKind, slot: string | null): VisualAsset | null {
  if (kind === 'base') return character.basePortrait;
  if (kind === 'expression') {
    return (character.expressionPortraits[slot as ExpressionType] ?? null) as VisualAsset | null;
  }
  if (kind === 'pose') return character.posePortraits[slot as PoseType] ?? null;
  if ((REFERENCE_SLOTS as readonly string[]).includes(kind)) {
    return character.referenceImages[kind as ReferenceSlot];
  }
  throw new Error(`未知资产类型：${kind}`);
}

function setAssetInSlot(character: Character, kind: AssetKind, slot: string | null, asset: VisualAsset): void {
  if (kind === 'base') {
    character.basePortrait = asset;
    return;
  }
  if (kind === 'expression') {
    character.expressionPortraits = {
      ...character.expressionPortraits,
      [slot as ExpressionType]: asset
    };
    return;
  }
  if (kind === 'pose') {
    character.posePortraits = { ...character.posePortraits, [slot as PoseType]: asset };
    return;
  }
  if ((REFERENCE_SLOTS as readonly string[]).includes(kind)) {
    character.referenceImages = { ...character.referenceImages, [kind as ReferenceSlot]: asset };
    return;
  }
  throw new Error(`未知资产类型：${kind}`);
}

function archiveAsset(
  character: Character,
  kind: AssetKind,
  slot: string | null,
  asset: VisualAsset
): void {
  const same = character.assetArchive.some(entry =>
    entry.kind === kind &&
    entry.slot === slot &&
    (asset.meta?.id ? entry.asset.meta?.id === asset.meta.id : entry.asset.dataUrl === asset.dataUrl)
  );
  if (!same) {
    character.assetArchive = [
      { kind, slot, asset: cloneAsset(asset) },
      ...character.assetArchive
    ];
  }
}

function isApprovedCurrent(asset: VisualAsset | null | undefined, project: Project, character: Character): asset is VisualAsset & { meta: VisualAssetMeta } {
  return !!asset?.meta &&
    asset.meta.status === 'approved' &&
    asset.meta.styleVersion === project.visualStyle.version &&
    asset.meta.designVersion === character.visualDesign.version &&
    (!asset.meta.identityFingerprint || asset.meta.identityFingerprint === portraitSourceFingerprint(asset));
}

/** 当前可用的已确认基准图：优先槽位，其次“待确认替换”时保留在归档中的旧基准。 */
export function resolveApprovedBase(project: Project, character: Character): VisualAsset | null {
  if (isApprovedCurrent(character.basePortrait, project, character)) return character.basePortrait;
  for (const entry of character.assetArchive) {
    if (!entry.mergedFromCharacterId && entry.kind === 'base' && isApprovedCurrent(entry.asset, project, character)) return entry.asset;
  }
  return null;
}

/** 当前可用的已确认参考图（base / front / side / back / face）。 */
export function resolveApprovedReference(
  project: Project,
  character: Character,
  reference: 'base' | ReferenceSlot
): VisualAsset | null {
  if (reference === 'base') return resolveApprovedBase(project, character);
  const base = resolveApprovedBase(project, character);
  const baseId = base?.meta?.id;
  if (!baseId) return null;
  const candidates = [
    character.referenceImages[reference],
    ...character.assetArchive.filter(entry => !entry.mergedFromCharacterId && entry.kind === reference).map(entry => entry.asset)
  ];
  return candidates.find(asset => isApprovedCurrent(asset, project, character) &&
    asset.meta.kind === reference && asset.meta.baseId === baseId &&
    (!asset.meta.portraitIdentityLock || asset.meta.portraitIdentityLock.baseFingerprint === assetSourceFingerprint(base.dataUrl))) ?? null;
}

function readerBase(project: Project, character: Character): VisualAsset | null {
  const approved = resolveApprovedBase(project, character);
  if (approved) return approved;
  if (character.basePortrait && !character.basePortrait.meta) return character.basePortrait;
  for (const entry of character.assetArchive) {
    if (!entry.mergedFromCharacterId && entry.kind === 'base' && !entry.asset.meta) return entry.asset;
  }
  return null;
}

function readerSlotAsset(
  project: Project,
  character: Character,
  kind: 'expression' | 'pose',
  slot: string
): VisualAsset | null {
  const base = resolveApprovedBase(project, character);
  const baseId = base?.meta?.id ?? null;
  const slotAsset = kind === 'expression'
    ? ((character.expressionPortraits[slot as ExpressionType] ?? null) as VisualAsset | null)
    : (character.posePortraits[slot as PoseType] ?? null);
  if (slotAsset) {
    if (!slotAsset.meta) return slotAsset;
    if (
      isApprovedCurrent(slotAsset, project, character) &&
      baseId !== null &&
      slotAsset.meta.baseId === baseId &&
      referenceMatchesApproved(project, character, slotAsset.meta.referenceId) &&
      portraitLockMatches(project, character, slotAsset)
    ) {
      return slotAsset;
    }
  }
  for (const entry of character.assetArchive) {
    if (entry.mergedFromCharacterId || entry.kind !== kind || entry.slot !== slot) continue;
    const asset = entry.asset;
    if (!asset.meta) return asset;
    if (
      isApprovedCurrent(asset, project, character) &&
      baseId !== null &&
      asset.meta.baseId === baseId &&
      referenceMatchesApproved(project, character, asset.meta.referenceId) &&
      portraitLockMatches(project, character, asset)
    ) {
      return asset;
    }
  }
  return null;
}

export function normalizePortraitEmotion(emotion: string | null | undefined): ExpressionType | null {
  const text = (emotion ?? '').trim();
  if ((CHARACTER_PORTRAIT_EXPRESSIONS as readonly string[]).includes(text)) return text as ExpressionType;
  if (/happy|joy|smil|开心|高兴|微笑|喜悦|愉快/i.test(text)) return 'happy';
  if (/sad|sorrow|悲伤|难过|哀伤|落寞/i.test(text)) return 'sad';
  if (/angry|愤怒|生气|恼怒|愠/i.test(text)) return 'angry';
  if (/surpris|惊讶|震惊|吃惊/i.test(text)) return 'surprised';
  if (/think|思考|沉思|疑惑|犹豫/i.test(text)) return 'thinking';
  if (/neutral|中性|平静/i.test(text)) return 'neutral';
  return null;
}

export function getReadablePortrait(project: Project, character: Character, emotion: string): VisualAsset | null {
  return getReadablePortraitTarget(project, character, emotion)?.asset ?? null;
}

export interface ReadablePortraitTarget {
  characterId: string;
  asset: VisualAsset;
  kind: CutoutTargetKind;
  slot: string | null;
  sourceFingerprint: string;
}

/** 阅读区当前实际显示的立绘及其本地抠像目标；只依赖已有资产，不发起生成。 */
export function getReadablePortraitTarget(
  project: Project,
  character: Character,
  emotion: string
): ReadablePortraitTarget | null {
  const expressionKey = normalizePortraitEmotion(emotion);
  if (expressionKey) {
    const expression = readerSlotAsset(project, character, 'expression', expressionKey);
    if (expression) {
      return {
        characterId: character.id,
        asset: expression,
        kind: 'expression',
        slot: expressionKey,
        sourceFingerprint: portraitSourceFingerprint(expression)
      };
    }
  }
  if (character.readingPose !== 'base') {
    const pose = readerSlotAsset(project, character, 'pose', character.readingPose);
    if (pose) {
      return {
        characterId: character.id,
        asset: pose,
        kind: 'pose',
        slot: character.readingPose,
        sourceFingerprint: portraitSourceFingerprint(pose)
      };
    }
  }
  const base = readerBase(project, character);
  return base
    ? {
        characterId: character.id,
        asset: base,
        kind: 'base',
        slot: null,
        sourceFingerprint: portraitSourceFingerprint(base)
      }
    : null;
}

function validateCutoutSlot(kind: CutoutTargetKind, slot: string | null): void {
  if (kind === 'base') {
    if (slot !== null) throw new Error('基准图抠像不接受槽位参数。');
    return;
  }
  if (kind === 'expression') {
    if (!slot || !(CHARACTER_PORTRAIT_EXPRESSIONS as readonly string[]).includes(slot)) {
      throw new Error('表情抠像必须指定有效的表情槽位。');
    }
    return;
  }
  if (!slot || !(POSE_TYPES as readonly string[]).includes(slot)) {
    throw new Error('姿态抠像必须指定有效的姿态槽位。');
  }
}

function cutoutSlotCandidates(character: Character, kind: CutoutTargetKind, slot: string | null): VisualAsset[] {
  const current = assetInSlot(character, kind, slot);
  const archived = character.assetArchive
    .filter(entry => !entry.mergedFromCharacterId && entry.kind === kind && entry.slot === slot)
    .map(entry => entry.asset);
  return [...(current ? [current] : []), ...archived];
}

function isOptimizableCutoutAsset(project: Project, character: Character, asset: VisualAsset): boolean {
  // 旧版无审核记录图片仍可读；有记录则必须属于当前已确认版本。
  return !asset.meta || isApprovedCurrent(asset, project, character);
}

/**
 * 主进程/渲染进程共用的候选校验。只按项目内角色/槽位/原始图指纹定位，
 * 不接受任何调用方传入的图片或坐标。
 */
export function resolvePortraitCutoutAsset(
  project: Project,
  target: { characterId: string; kind: CutoutTargetKind; slot: string | null; sourceFingerprint: string }
): VisualAsset {
  validateCutoutSlot(target.kind, target.slot);
  const character = project.characters.find(item => item.id === target.characterId);
  if (!character) throw new Error('角色不存在，无法优化立绘。');
  const match = cutoutSlotCandidates(character, target.kind, target.slot)
    .find(asset => assetSourceFingerprint(asset.dataUrl) === target.sourceFingerprint);
  if (!match) throw new Error('要优化的立绘已发生变化，请刷新阅读画面后重试。');
  if (!isOptimizableCutoutAsset(project, character, match)) {
    throw new Error('该立绘尚未确认或版本已过期，不能应用本地抠像。');
  }
  return match;
}

/** 将主进程返回的透明副本绑定回当前项目；过期、跨项目或跨槽位结果一律拒绝。 */
export function applyPortraitCutoutResult(project: Project, result: OptimizePortraitResult): Project {
  if (result.projectId !== project.id) throw new Error('抠像结果属于其他项目，已拒绝应用。');
  validateCutoutSlot(result.kind, result.slot);
  const character = project.characters.find(item => item.id === result.characterId);
  if (!character) throw new Error('抠像结果对应的角色不存在。');
  const asset = resolvePortraitCutoutAsset(project, {
    characterId: result.characterId,
    kind: result.kind,
    slot: result.slot,
    sourceFingerprint: result.sourceFingerprint
  });
  const cutout = sanitizePortraitCutout(asset.dataUrl, result.cutout);
  if (!cutout) throw new Error('抠像结果无效或与原始立绘不匹配，已保留原图。');
  const replace = (candidate: VisualAsset): VisualAsset => {
    if (assetSourceFingerprint(candidate.dataUrl) !== result.sourceFingerprint) return candidate;
    return { ...cloneAsset(candidate), cutout };
  };
  return withCharacter(project, result.characterId, mutable => {
    const current = assetInSlot(mutable, result.kind, result.slot);
    if (current && assetSourceFingerprint(current.dataUrl) === result.sourceFingerprint) {
      setAssetInSlot(mutable, result.kind, result.slot, replace(current));
      return mutable;
    }
    mutable.assetArchive = mutable.assetArchive.map(entry =>
      entry.kind === result.kind &&
      entry.slot === result.slot &&
      assetSourceFingerprint(entry.asset.dataUrl) === result.sourceFingerprint
        ? { ...entry, asset: replace(entry.asset) }
        : entry
    );
    return mutable;
  });
}

function sceneAssetIsCurrent(
  project: Project,
  scene: Scene,
  asset: VisualAsset
): boolean {
  if (!asset.meta) return true;
  if (project.visualStyle.status !== 'approved' || scene.promptStatus !== 'approved') return false;
  if (asset.meta.status !== 'approved' || asset.meta.styleVersion !== project.visualStyle.version) return false;
  if (asset.meta.backgroundVariantKey) {
    if (deriveBackgroundIdentity(project, scene)?.variantId === asset.meta.backgroundVariantKey) return true;
    // A registry mapping changes the identity namespace, not the reviewed
    // pixels or this occurrence's environment. Keep its installed legacy
    // image while cross-scene lookup still requires current scoped identity.
    if (!project.worldBible || project.worldBible.source !== worldSource(project)) return false;
    if (asset.meta.backgroundVariantKey === legacyBackgroundIdentity(project, scene)?.variantId) return true;
    return !asset.meta.reusedFromSceneId && asset.meta.sceneKey === sceneBackgroundKeyDigest(scene) &&
      (asset.meta.promptVersion === undefined || asset.meta.promptVersion === scene.promptVersion);
  }
  if (asset.meta.sceneKey !== undefined) {
    return asset.meta.sceneKey === sceneBackgroundKeyDigest(scene);
  }
  // 旧资产没有 sceneKey：沿用 promptVersion 的兼容判断，但仍受环境/提示词安全门约束。
  return asset.meta.promptVersion === undefined || asset.meta.promptVersion === scene.promptVersion;
}

/** 新场景图绑定风格、环境数据与最终背景提示词；无元数据旧图片保持兼容。 */
export function getReadableSceneImage(project: Project, scene: Scene | null): VisualAsset | null {
  if (!scene) return null;
  for (const asset of [scene.image, ...scene.imageArchive]) {
    if (!asset || sceneAssetIssue(project, asset)) continue;
    // 旧版无审核记录图片保持可读：升级不能因为缺少新元数据而隐藏用户已有画面。
    if (!asset.meta) return asset;
    if (sceneAssetIsCurrent(project, scene, asset)) return asset;
  }
  return null;
}

export function getApprovedSceneImages(project: Project, scene: Scene): VisualAsset[] {
  return [scene.image, ...scene.imageArchive].filter((asset): asset is VisualAsset =>
    !!asset?.meta && !sceneAssetIssue(project, asset) && sceneAssetIsCurrent(project, scene, asset));
}

export function getSceneAssetBlockReason(project: Project, scene: Scene): string | null {
  if (!scene.image) return '请先生成或导入场景图片。';
  if (sceneAssetIssue(project, scene.image)) return '此图已标记异常，请生成或导入另一张图后再确认。';
  if (project.visualStyle.status !== 'approved') return '请先批准全书风格。';
  if (scene.promptStatus !== 'approved') return '请先批准场景提示词。';
  if (scene.type === 'background' &&
      (environmentCompletenessProblems(scene).length > 0 || environmentContaminationProblems(scene, project).length > 0)) {
    return '场景环境数据尚未完整，或仍包含人物/动作/服装。背景只展示环境，人物通过立绘显示；请在阅读准备中重新准备当前窗口。';
  }
  if (scene.type === 'background' && scenePromptContaminationProblems(scene.prompt, project).length > 0) {
    return '场景提示词仍包含人物、剧情或服装内容，不能作为纯背景生成。请重新准备当前窗口或改写为环境提示词。';
  }
  const meta = scene.image.meta;
  if (meta) {
    if (meta.styleVersion !== project.visualStyle.version) {
      return '场景图片已过期：全书风格已修改，请重新生成或导入。';
    }
    if (meta.sceneKey !== undefined && meta.sceneKey !== sceneBackgroundKeyDigest(scene)) {
      return '场景图片已过期：环境数据或背景提示词已修改，请重新生成或导入。';
    }
    if (meta.sceneKey === undefined && meta.promptVersion !== undefined && meta.promptVersion !== scene.promptVersion) {
      return '场景图片已过期：场景提示词已修改，请重新生成或导入。';
    }
  }
  return null;
}

export function confirmSceneAsset(project: Project, sceneId: string): Project {
  const scene = project.scenes.find(item => item.id === sceneId);
  if (!scene) throw new Error('场景不存在。');
  const block = getSceneAssetBlockReason(project, scene);
  if (block) throw new Error(block);
  const image = scene.image!;
  const asset = image.meta ? image : createGeneratedAsset(project, { type: 'scene', id: sceneId }, image.dataUrl, '用户确认的已有场景图');
  return touch({ ...project, scenes: project.scenes.map(item => item.id === sceneId ? {
    ...item, imageReplacementReviewRequired: undefined,
    image: { ...asset, meta: { ...asset.meta!, status: 'approved' as const } }
  } : item) });
}

/** 只格式化白名单内的可渲染风格字段；notes、证据与来源说明永不进入图片请求。 */
/**
 * 只丢弃“整字段就是未知占位”的值（原文未明确/未描述/不详/待补充），
 * 不裁剪、不改写用户在真实描述中包含这些词的文本；“无饰品”“无胡须”等明确否定义保留。
 */
const STANDALONE_UNKNOWN_PLACEHOLDERS = ['原文未明确', '原文未描述', '未描述', '不详', '待补充'];

function isStandaloneUnknownPlaceholder(value: string): boolean {
  const normalized = value.trim().replace(/[。．.!！?？]+$/u, '').trim();
  return STANDALONE_UNKNOWN_PLACEHOLDERS.includes(normalized);
}

function renderableText(value: string): string {
  const trimmed = value.trim();
  return isStandaloneUnknownPlaceholder(trimmed) ? '' : trimmed;
}

const styleLabels = {
  genre: '题材', era: '时代', region: '地域', rendering: '呈现方式',
  palette: '主色调', lighting: '光线', texture: '质感'
} as const;

// Book-wide style is free text, including in older projects. Keep scene subjects
// out of reusable portraits, without changing approved fields or character facts.
const sceneSubject = /雪|雨|雾|霜|冰雹|冰晶|结冰|融冰|雷电|闪电|暴风|风沙|沙尘|尘埃|灰烬|飞灰|泥水|水滴|水珠|露珠|湿气|烟雾|烟尘|烟斗|火光|火焰|火星|火花|飘落|飞舞|花瓣|落叶|冬季|冬日|严冬|寒冬|冬天|户外|室外|室内|场景|背景|环境|景物|风景|街道|街景|走廊|楼道|宿舍|建筑|墙面|地面|路面|水泥|屋顶|窗外|森林|树林|天空|顶灯|屏幕|霓虹|\b(?:snow\w*|frost\w*|rain(?:y|fall|drops?)?|mist(?:y)?|fog\w*|blizzard|winter\w*|hail|sleet|dust\w*|smoke|sparks?|embers?|petals?|indoors?|outdoors?|background|landscape|corridor|hallway|street)\b/iu;

function portraitStyleValue(value: string): string {
  // Keep colour names semantic. E.g. 雪白 is a colour, not a weather direction.
  const normalized = value.replace(/雪白|霜白/gu, '纯白').replace(/\bsnow[- ]white\b/giu, 'pure white');
  return normalized.split(/[，,；;。！？!?、\n]+/u).map(part => part.trim())
    .filter(part => part && !sceneSubject.test(part) && !describesAlternatePortraitStates(part) &&
      !/交替(?:呈现|切换)|(?:多|不同)(?:个|种)?镜头/u.test(part))
    .join('，');
}

/** Share the scene filter between character design and image submission. */
export function portraitStyleSummary(style: VisualStyle, type: 'character' | 'expression' | 'pose' = 'character',
  forDesign = false): string {
  // Clothing design can use period and region. Image composition and lighting belong to the portrait template.
  const fields = forDesign ? ['era', 'region', 'rendering', 'palette', 'texture'] as const
    : ['rendering', 'palette', 'texture'] as const;
  return fields.flatMap(field => {
    const value = resolveStyleAliasForType(style[field], type) ?? renderableText(style[field]);
    const ui = inspectUiContamination(value);
    if (ui.contaminated) throw new Error(ui.message);
    const text = portraitStyleValue(value);
    return text ? [`${styleLabels[field]}：${text}`] : [];
  }).join('；');
}

function formatStyle(style: VisualStyle, type: ImagePromptType): string {
  if (type === 'character' || type === 'expression' || type === 'pose') return portraitStyleSummary(style, type);
  return IMAGE_STYLE_PROMPT_FIELDS.flatMap(field => {
    const value = resolveStyleAliasForType(style[field], type) ?? renderableText(style[field]);
    return value ? [`${styleLabels[field]}：${value}`] : [];
  }).join('；');
}

export function basePortraitAppearanceFacts(character: Character): Character['appearanceFacts'] {
  const before = character.baseAppearanceBefore;
  if (before === undefined) return character.appearanceFacts;
  return character.appearanceFacts.flatMap(fact => {
    const evidenceParagraphIds = fact.evidenceParagraphIds.filter(id => /^p-\d+$/.test(id) && Number(id.slice(2)) < before);
    return evidenceParagraphIds.length ? [{ ...fact, evidenceParagraphIds }] : [];
  });
}

function characterFacts(character: Character, singlePortrait: boolean): string {
  return basePortraitAppearanceFacts(character)
    .map(fact => renderableText(fact.description))
    .filter(Boolean)
    .filter(fact => !singlePortrait || !describesAlternatePortraitStates(fact))
    .join('；');
}

/** 全书风格负向字段原样进入 negative；不再写进正向句子。 */
function negativeStyle(style: VisualStyle): string {
  return IMAGE_NEGATIVE_PROMPT_FIELDS
    .map(field => style[field].trim())
    .filter(Boolean)
    .map(value => value.replace(/^应避免[：:]\s*/, '').replace(/[。.]$/, ''))
    .join('、');
}

/** 用户审核确认的 avoid 只作为负向约束，不得被当作正向画面前缀。 */
function negativeDesign(design: VisualDesign): string {
  return renderableText(design.avoid).replace(/^需要避免[：:]\s*/, '').replace(/[。.]$/, '');
}

function derivedPurpose(project: Project, character: Character, target: NormalizedTarget, referenceName: string): string {
  const kind = target.kind;
  const commonPreserve = '保持同一角色的脸型、五官、肤色、发型、发色、体型、服装款式与配色、配饰和身份识别特征一致。';
  const noInvention = '遵循设定与已列出的外观和道具。';
  const preserveFacts = '保留原文事实或视觉设定中明确列出的随身物、道具、坐姿或身体状态。';
  const whitePortraitFrame = '保持腰部以上的单人半身取景，头顶、完整发型与双肩全部入镜，四周留出安全边距。';
  if (kind === 'expression') {
    const expression = target.expression as ExpressionType;
    return `任务：以${referenceName}为参考进行局部编辑，只把面部表情改为“${EXPRESSION_LABELS[expression]}”。${commonPreserve}${whitePortraitFrame}保持姿势、半身构图、纯白背景与服装不变。${preserveFacts}${noInvention}`;
  }
  if (kind === 'pose') {
    const pose = target.pose as PoseType;
    return `任务：以${referenceName}为参考进行姿态编辑，只把角色姿态调整为“${POSE_LABELS[pose]}”。${commonPreserve}${whitePortraitFrame}面部表情、发型与服装细节保持不变；姿态符合原文事实与角色实际状况。${preserveFacts}${noInvention}`;
  }
  if (kind === 'face') {
    return `任务：以${referenceName}为参考，生成同一角色的面部特写（参考图编辑）。只改变取景距离与面部细节呈现。${commonPreserve}${noInvention}`;
  }
  if (kind === 'front') {
    return `任务：以${referenceName}为参考，生成同一角色的正面全身视图，直面镜头，从头顶到鞋底完整入镜。只改变视角与身体朝向以清楚展示正面。${commonPreserve}${noInvention}`;
  }
  if (kind === 'side') {
    return `任务：以${referenceName}为参考，生成同一角色的严格侧面全身视图，整个身体旋转90度，鼻尖朝画面侧边，从头顶到鞋底完整入镜。只改变视角与身体朝向以清楚展示侧面轮廓。${commonPreserve}${noInvention}`;
  }
  return `任务：以${referenceName}为参考，生成同一角色的背面全身视图，整个身体旋转180度，背对镜头，从头顶到鞋底完整入镜。只改变视角以清楚展示背面发型与服装结构。${commonPreserve}${noInvention}`;
}

/**
 * 由项目当前状态推导出可执行的生成阻塞原因；null 表示可以生成。
 * 该函数同时被 buildAssetPrompt 与主进程生成入口使用，保证 UI 与后端原因一致。
 */
/** Validate the current scene draft before approval, independently of review status. */
export function getScenePromptBlockReason(project: Project, sceneId: string): string | null {
  const scene = project.scenes.find(item => item.id === sceneId);
  if (!scene) return '场景不存在。';
  if (!scene.prompt.trim()) return '场景提示词为空，请先填写场景提示词。';
  const target = normalizeImageTarget({ type: 'scene', id: sceneId });
  if (scene.type === 'illustration') return composedPromptProblem(project, target);
  const environmentProblems = [
    ...environmentCompletenessProblems(scene),
    ...environmentContaminationProblems(scene, project),
    ...environmentUiContaminationProblems(scene)
  ];
  if (environmentProblems.length) {
    return `${environmentProblems[0]}。请在阅读准备中修正当前场景的环境数据。`;
  }
  // Evaluate the same projection as submission without changing the draft.
  const projectedPrompt = projectedSceneStoredPrompt(scene);
  if (!projectedPrompt) return '场景提示词在移除旧版界面版式后为空，请描述实际环境。';
  const promptProblems = scenePromptContaminationProblems(projectedPrompt, project);
  if (promptProblems.length) return `${promptProblems[0]}。请保留地点、光线与可见物件等环境信息。`;
  const uiPromptProblems = scenePromptUiContaminationProblems(scene.prompt);
  if (uiPromptProblems.length) return uiPromptProblems[0];
  return composedPromptProblem(project, target);
}

export function getGenerationBlockReason(project: Project, rawTarget: ImageTarget): string | null {
  let target: NormalizedTarget;
  try {
    target = normalizeImageTarget(rawTarget);
  } catch (error) {
    return (error as Error).message;
  }
  const style = project.visualStyle;
  if (style.status !== 'approved') return '全书风格尚未审核通过，请先在“全书风格”页完成审核。';
  if (!style.rendering.trim()) return '全书风格缺少“呈现方式”，无法作为统一风格生成。';

  if (target.type === 'scene') {
    const scene = project.scenes.find(item => item.id === target.id);
    if (!scene) return '场景不存在。';
    if (scene.promptStatus !== 'approved') return '场景提示词尚未审核通过，请先审核场景。';
    return getScenePromptBlockReason(project, target.id);
  }

  const character = project.characters.find(item => item.id === target.id);
  if (!character) return '角色不存在。';
  if (character.visualDesign.status !== 'approved') {
    return '角色视觉设计尚未审核通过，请先生成/编辑并审核详细设计。';
  }
  if (target.kind === 'base') return designCompletenessProblems(character.visualDesign)[0] ?? composedPromptProblem(project, target);

  const base = resolveApprovedBase(project, character);
  if (!base) {
    return character.basePortrait?.meta
      ? '当前基准图尚未确认，或基准图版本已过期；请先确认当前版本的基准图。'
      : '尚未确认可用作参考的基准图；请先生成或导入基准图并明确确认。';
  }
  const referenceKey = target.reference ?? 'base';
  const reference = resolveApprovedReference(project, character, referenceKey);
  if (!reference) {
    return `所选来源“${REFERENCE_LABELS[referenceKey]}”尚未确认，或版本已过期；请先确认该参考图。`;
  }
  if (referenceKey !== 'base' && !reference.meta?.kind) {
    return '参考图缺少版本元数据，无法确认它属于当前设计。';
  }
  return composedPromptProblem(project, target);
}

/** 确定性的生成上下文令牌；不依赖当前时间或 Node crypto。 */
export function getGenerationContext(project: Project, rawTarget: ImageTarget): string {
  const target = normalizeImageTarget(rawTarget);
  if (target.type === 'scene') {
    const scene = project.scenes.find(item => item.id === target.id);
    if (!scene) throw new Error('场景不存在');
    return `ctx1:${JSON.stringify({
      projectId: project.id,
      target: { type: 'scene', id: target.id, kind: 'base' },
      styleStatus: project.visualStyle.status,
      styleVersion: project.visualStyle.version,
      promptStatus: scene.promptStatus,
      promptVersion: scene.promptVersion,
      cgCast:scene.cgCast, cgBackground:scene.cgBackground,
      // 环境数据可能在不改变 promptVersion 的情况下更新（例如重新准备）；
      // 内容指纹保证旧异步结果与旧图片不会被视为当前版本。
      sceneKey: sceneBackgroundKeyDigest(scene),
      backgroundVariantKey: deriveBackgroundIdentity(project, scene)?.variantId ?? null
    })}`;
  }

  const character = project.characters.find(item => item.id === target.id);
  if (!character) throw new Error('角色不存在');
  const base = target.kind === 'base' ? null : resolveApprovedBase(project, character);
  const reference = target.kind === 'base'
    ? null
    : resolveApprovedReference(project, character, target.reference ?? 'base');
  return `ctx1:${JSON.stringify({
    projectId: project.id,
    target: {
      type: 'character',
      id: target.id,
      kind: target.kind,
      expression: target.expression ?? null,
      pose: target.pose ?? null,
      reference: target.reference ?? (target.kind === 'base' ? null : 'base')
    },
    styleStatus: project.visualStyle.status,
    styleVersion: project.visualStyle.version,
    designStatus: character.visualDesign.status,
    designVersion: character.visualDesign.version,
    baseAppearanceBefore: character.baseAppearanceBefore,
    baseId: base?.meta?.id ?? null,
    referenceId: reference?.meta?.id ?? null,
    baseFingerprint: base ? assetSourceFingerprint(base.dataUrl) : null,
    referenceFingerprint: reference ? assetSourceFingerprint(reference.dataUrl) : null
  })}`;
}

const UI_NEGATIVE = 'UI、界面元素、对话框、对话气泡、姓名栏、悬浮文字面板、字幕、游戏界面、菜单按钮、HUD、水印';
const BACKGROUND_NEGATIVE = `人物、人物剪影、可识别人形、${UI_NEGATIVE}`;
const PORTRAIT_NEGATIVE = '文字、字幕、水印、UI、界面元素、渐变、纹理、投影、场景背景、无关人物';
const SINGLE_PORTRAIT_FRAME = '纯白色 #FFFFFF 背景上的一张单人上半身肖像：画面中角色只出现一次，居中，单一正面视角，光线均匀柔和。';
const MULTI_PORTRAIT_NEGATIVE = '多人、重复人物、同一角色的多个分身、多种造型、多角度、拼贴、拼版、分格、角色设定表、三视图、contact sheet、character sheet、collage、duplicate person';

/** 图片类型：场景背景仍是 scenes，剧情 CG 由独立 builder 承担。 */
function imagePromptTypeOf(target: NormalizedTarget): ImagePromptType {
  if (target.type === 'scene') return 'background';
  if (target.kind === 'expression') return 'expression';
  if (target.kind === 'pose') return 'pose';
  return 'character';
}

function scenePositiveBody(body: string): string {
  return body.replace(/^场景背景(?:（纯环境空镜）)?[：:]\s*/, '').trim() || body;
}

/**
 * 唯一的内部组装入口（不读取审批门，不做抛错）。所有公开构造器都经过同一个
 * 白名单与 validator；正向只保留正面的画面描述，界面/负向约束全部进入 negative。
 */
function composeImagePrompt(project: Project, target: NormalizedTarget): ImagePromptSpec {
  const style = project.visualStyle;
  const type = imagePromptTypeOf(target);
  const singlePortrait = target.type === 'character' && ['base', 'expression', 'pose'].includes(target.kind);
  const styleText = formatStyle(style, type);
  const styleLine = styleText ? `全书统一视觉风格：${styleText}` : '';
  const negative = negativeStyle(style);
  if (target.type === 'scene') {
    const scene = project.scenes.find(item => item.id === target.id)!;
    if (scene.type === 'illustration') {
      const evidence = scene.evidenceRefs.map(ref => ref.quote).join('\n');
      const characterIds = project.characters.filter(character => scene.presentCharacters.includes(character.id) &&
        [character.name, ...character.aliases].some(name => name.trim() && evidence.includes(name.trim())) &&
        character.appearanceFacts.every(fact => fact.evidenceParagraphIds.some(id => Number(id.slice(2)) < scene.paragraphEndIdx)))
        .map(character => character.id);
      return buildEventCgPrompt(project, { visualPrompt: scene.prompt, characterIds,
        groundedProps: scene.requiredObjects.filter(object => object.trim() && evidence.includes(object.trim())) });
    }
    // 唯一背景提示词边界：只读取环境数据/用户已审核的环境提示词 + 白名单风格字段。
    // 绝不拼接 summary、composition、presentCharacters、requiredObjects、角色名或风格备注。
    const backgroundBody = projectEmptyBackground(effectiveSceneBackgroundPrompt(project, scene));
    return {
      positive: joinPromptSegments([
        `场景背景：${scenePositiveBody(backgroundBody)}`,
        styleLine,
        '画面只表现地点、空间、家具与场景物件，前景干净。'
      ], '\n'),
      negative: appendNegativeSegments([negative, BACKGROUND_NEGATIVE]),
      type: 'background',
      version: IMAGE_PROMPT_TEMPLATE_VERSION
    };
  }

  const character = project.characters.find(item => item.id === target.id)!;
  const layoutProblem = singlePortrait ? singlePortraitDesignProblem(character.visualDesign) : null;
  if (layoutProblem) throw new Error(layoutProblem);
  const designText = characterPortraitDescription(character.visualDesign);
  const facts = characterFacts(character, singlePortrait);
  const designLine = designText ? `视觉设定：${designText}` : '';
  const factsLine = facts ? `原文外貌事实（最高优先级）：${facts}` : '';
  const characterNegative = appendNegativeSegments([
    negative,
    negativeDesign(character.visualDesign),
    PORTRAIT_NEGATIVE,
    singlePortrait ? MULTI_PORTRAIT_NEGATIVE : ''
  ]);

  if (target.kind === 'base') {
    return {
      positive: joinPromptSegments([
        SINGLE_PORTRAIT_FRAME,
        styleLine,
        factsLine,
        designLine,
        '采用一种自然的固定姿态、一个平静表情和一套固定造型。腰部以上取景，头顶、完整发型与双肩全部入镜，保留安全留边。原文明确的必要道具、坐姿或身体状态在这同一个构图中呈现。',
        '原文事实优先于视觉设定与风格；若发生冲突，以原文事实为准。'
      ], '\n'),
      negative: characterNegative,
      type,
      version: IMAGE_PROMPT_TEMPLATE_VERSION
    };
  }

  const referenceKey = target.reference ?? 'base';
  const referenceName = REFERENCE_LABELS[referenceKey];
  const purpose = derivedPurpose(project, character, target, referenceName);
  return {
    positive: joinPromptSegments([
      singlePortrait ? SINGLE_PORTRAIT_FRAME : `角色视图：${ASSET_KIND_LABELS[target.kind]}`,
      styleLine,
      singlePortrait ? '' : factsLine,
      singlePortrait ? '' : designLine,
      purpose,
      '原文事实优先于视觉设定、风格与参考图；若发生冲突，以原文事实为准。'
    ], '\n'),
    negative: characterNegative,
    type,
    version: IMAGE_PROMPT_TEMPLATE_VERSION
  };
}

/** 生成门与构造器共用：返回首个可操作问题，绝不静默清洗。 */
function composedPromptProblem(project: Project, target: NormalizedTarget): string | null {
  try {
    const spec = composeImagePrompt(project, target);
    const result = validateImagePromptSpec(spec);
    return result.ok ? null : result.issues[0].message;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * 唯一的图片提示词构造器：返回正向/负向分离的 `ImagePromptSpec`。
 * 正向不包含界面词（含否定用法）；negative 承担人物/界面/文字排除和用户 avoid。
 */
export function buildImagePrompt(project: Project, rawTarget: ImageTarget): ImagePromptSpec {
  const target = normalizeImageTarget(rawTarget);
  const block = getGenerationBlockReason(project, target);
  if (block) throw new Error(block);
  const spec = composeImagePrompt(project, target);
  assertValidImagePromptSpec(spec);
  return spec;
}

/** 审阅草稿时预览基准图提示词，提交生图仍须通过 buildImagePrompt 的审核门禁。 */
export function previewBasePortraitPrompt(project: Project, characterId: string): ImagePromptSpec {
  const target = normalizeImageTarget({ type: 'character', id: characterId, kind: 'base' });
  if (!project.characters.some(character => character.id === characterId)) throw new Error('角色不存在。');
  const spec = composeImagePrompt(project, target);
  assertValidImagePromptSpec(spec);
  return spec;
}

/**
 * 兼容旧调用方的字符串入口：只返回 validated positive。
 * 需要 negative 的调用方必须改用 `buildImagePrompt`，不要把两段拼回正向。
 */
export function buildAssetPrompt(project: Project, rawTarget: ImageTarget): string {
  return buildImagePrompt(project, rawTarget).positive;
}

// ---------- 独立事件 CG / UI 素材契约（不经过 ImageTarget，不回退到场景背景） ----------

export interface EventCgPromptInput {
  /** 用户已审核的剧情画面描述；只用于 event_cg，不读取 scene.environment。 */
  visualPrompt: string;
  /** 原文/审核确认过的真实道具；空字符串与未知占位会被省略。 */
  groundedProps?: string[];
  /** 可选：为画面角色提供已审核设计白名单（不含姓名、备注、情绪文本）。 */
  characterIds?: string[];
  camera?: CameraInput;
  /** 精确风格别名（如 Japanese Visual Novel / 日系视觉小说风格）按 event_cg 映射。 */
  styleAlias?: string;
}

export interface UiAssetPromptInput {
  /** 隔离的界面素材描述；允许 UI 词，仅用于 ui_asset。 */
  visualPrompt: string;
  screenName?: string;
  elements?: string[];
  /** 只接受精确风格别名；不读取场景、环境或已审核背景提示词。 */
  styleAlias?: string;
  camera?: CameraInput;
}

function styleAliasLine(alias: string | undefined, type: ImagePromptType, styleText: string): string {
  const aliasText = alias?.trim() ?? '';
  const canonical = aliasText ? resolveStyleAliasForType(aliasText, type) : null;
  if (canonical && !styleText) return `全书统一视觉风格：${canonical}`;
  if (canonical && !styleText.includes(canonical)) return `风格别名映射：${canonical}`;
  return '';
}

/**
 * 剧情事件 CG：只使用已审核风格白名单、用户审核过的画面提示词、原文依据的道具、
 * 已审核角色设计和可选结构化镜头。绝不拼接场景 environment、summary 或在场角色数组。
 */
export function buildEventCgPrompt(project: Project, input: EventCgPromptInput): ImagePromptSpec {
  if (project.visualStyle.status !== 'approved') {
    throw new Error('全书风格尚未审核通过，无法生成剧情 CG 提示词。');
  }
  const reviewedPrompt = input.visualPrompt.trim();
  if (!reviewedPrompt) throw new Error('剧情 CG 缺少用户审核过的画面提示词。');
  const styleText = formatStyle(project.visualStyle, 'event_cg');
  const groundedProps = (input.groundedProps ?? [])
    .map(renderableText)
    .filter(Boolean);
  const characterIds = input.characterIds ?? [];
  const characterDesigns = characterIds
    .map(id => project.characters.find(character => character.id === id))
    .filter((character): character is Character => character?.visualDesign.status === 'approved')
    .map(character => characterPortraitDescription(character.visualDesign))
    .filter(Boolean);
  const camera = formatCamera(input.camera);
  const characterNegative = characterIds
    .map(id => project.characters.find(character => character.id === id))
    .filter((character): character is Character => character?.visualDesign.status === 'approved')
    .map(character => negativeDesign(character.visualDesign))
    .filter(Boolean)
    .join('、');
  const aliasLine = styleAliasLine(input.styleAlias, 'event_cg', styleText);

  const spec: ImagePromptSpec = {
    positive: joinPromptSegments([
      '剧情事件CG',
      styleText ? `全书统一视觉风格：${styleText}` : '',
      aliasLine,
      groundedProps.length ? `画面中真实出现的经审核道具：${groundedProps.join('、')}` : '',
      characterDesigns.length ? `角色视觉设定：${characterDesigns.join('；')}` : '',
      `画面内容：${reviewedPrompt}`,
      camera ? `镜头：${camera}` : ''
    ], '\n'),
    negative: appendNegativeSegments([
      negativeStyle(project.visualStyle),
      characterNegative,
      UI_NEGATIVE
    ]),
    type: 'event_cg',
    version: IMAGE_PROMPT_TEMPLATE_VERSION
  };
  assertValidImagePromptSpec(spec);
  return spec;
}

/**
 * UI 素材契约：唯一允许正向写界面元素的类型。它只读取显式输入的界面描述和
 * 全书风格白名单，绝不回退到场景背景、环境数据或已审核场景提示词。
 */
export function buildUiAssetPrompt(project: Project, input: UiAssetPromptInput): ImagePromptSpec {
  if (project.visualStyle.status !== 'approved') {
    throw new Error('全书风格尚未审核通过，无法生成 UI 素材提示词。');
  }
  const reviewedPrompt = input.visualPrompt.trim();
  if (!reviewedPrompt) throw new Error('UI 素材缺少明确的界面素材描述；不会回退到场景背景提示词。');
  const styleText = formatStyle(project.visualStyle, 'ui_asset');
  const elements = (input.elements ?? []).map(value => value.trim()).filter(Boolean);
  const camera = formatCamera(input.camera);
  const aliasLine = styleAliasLine(input.styleAlias, 'ui_asset', styleText);

  const spec: ImagePromptSpec = {
    positive: joinPromptSegments([
      input.screenName?.trim() ? `游戏界面素材：${input.screenName.trim()}` : '游戏界面素材',
      styleText ? `全书统一视觉风格：${styleText}` : '',
      aliasLine,
      elements.length ? `界面元素：${elements.join('、')}` : '',
      `界面描述：${reviewedPrompt}`,
      camera ? `版式：${camera}` : ''
    ], '\n'),
    negative: appendNegativeSegments([
      negativeStyle(project.visualStyle),
      '水印、截图噪点、无关角色'
    ]),
    type: 'ui_asset',
    version: IMAGE_PROMPT_TEMPLATE_VERSION
  };
  assertValidImagePromptSpec(spec);
  return spec;
}

function applyStyleContents(current: VisualStyle, patch: Partial<VisualStyle>): VisualStyle {
  const next: VisualStyle = { ...current };
  for (const field of STYLE_CONTENT_FIELDS) {
    const value = patch[field];
    if (value === undefined) continue;
    if (field === 'evidenceParagraphIds') {
      if (!Array.isArray(value)) throw new Error('证据段落必须是段落 ID 数组');
      next.evidenceParagraphIds = [...value];
    } else if (typeof value === 'string') {
      (next as unknown as Record<string, string>)[field] = value;
    }
  }
  return next;
}

export function updateVisualStyle(project: Project, patch: Partial<VisualStyle>): Project {
  if (patch.status !== undefined || patch.version !== undefined) {
    throw new Error('请使用审核函数修改风格状态/版本');
  }
  const current = project.visualStyle;
  const next = applyStyleContents(current, patch);
  if (!changedStyleContent(current, next)) return project;
  validateEvidenceIds(project, next.evidenceParagraphIds);
  if (!changedStyleContentExceptNotes(current, next)) {
    // 仅 notes 变化不改变图片指令：保留批准状态、版本、已确认图片与在途生成上下文。
    return touch({ ...project, visualStyle: next });
  }
  return touch({
    ...project,
    visualStyle: {
      ...next,
      status: 'unreviewed',
      version: current.version + 1
    }
  });
}

export function approveVisualStyle(project: Project): Project {
  const style = project.visualStyle;
  if (!style.rendering.trim()) throw new Error('不能审核空的风格：请至少填写“呈现方式”（rendering）。');
  if (meaningfulStyleContentCount(style) < 2) {
    throw new Error('风格内容过于空泛：请至少填写呈现方式与一项题材/时代/地域/配色/光线细节。');
  }
  validateEvidenceIds(project, style.evidenceParagraphIds);
  if (style.status === 'approved') return project;
  return touch({ ...project, visualStyle: { ...style, status: 'approved' } });
}

function applyDesignContents(current: VisualDesign, patch: Partial<VisualDesign>): VisualDesign {
  const next: VisualDesign = { ...current };
  for (const field of DESIGN_CONTENT_FIELDS) {
    const value = patch[field];
    if (value === undefined) continue;
    if (typeof value !== 'string') throw new Error(`视觉设计字段 ${field} 必须是文本`);
    next[field] = value;
  }
  return next;
}

export function updateCharacterDesign(project: Project, characterId: string, patch: Partial<VisualDesign>): Project {
  if (patch.status !== undefined || patch.version !== undefined) {
    throw new Error('请使用审核函数修改设计状态/版本');
  }
  return withCharacter(project, characterId, character => {
    const current = character.visualDesign;
    const next = applyDesignContents(current, patch);
    if (!changedDesignContent(current, next) && current.portraitPrompt === next.portraitPrompt) return character;
    if (!changedDesignContentExceptNotes(current, next)) {
      // Keep raw editor text without invalidating assets if the rendered prompt is identical.
      return { ...character, visualDesign: next };
    }
    return {
      ...character,
      visualDesign: {
        ...next,
        pendingPortraitReview: patch.portraitPrompt === undefined ? current.pendingPortraitReview : undefined,
        portraitRepair: undefined,
        status: patch.portraitPrompt === undefined ? 'unreviewed' : 'edited',
        version: current.version + 1
      }
    };
  });
}

export function approveCharacterDesign(project: Project, characterId: string): Project {
  if (project.visualStyle.status !== 'approved') {
    throw new Error('全书风格尚未审核通过，不能审核角色视觉设计。');
  }
  return withCharacter(project, characterId, character => {
    const design = character.visualDesign;
    const [problem] = designCompletenessProblems(design);
    if (problem) throw new Error(problem);
    if (design.status === 'approved') return character;
    return { ...character, visualDesign: { ...design, pendingPortraitReview: undefined, portraitRepair: undefined, status: 'approved' } };
  });
}

export function applyStyleProposal(project: Project, result: VisualStyleProposal): Project {
  if (result.projectId !== project.id) throw new Error('风格建议来自其他项目，已拒绝应用。');
  if (result.sourceVersion !== project.visualStyle.version) {
    throw new Error('风格建议已过期：项目风格在此期间被修改，请重新生成建议。');
  }
  if (
    typeof result.reviewContextToken !== 'string'
    || !result.reviewContextToken.trim()
    || result.reviewContextToken !== styleProposalContextToken(project)
  ) {
    throw new Error('风格建议已过期：审核说明（notes）在生成后被修改，请重新生成建议。');
  }
  const current = project.visualStyle;
  const proposal = VisualStyleSchema.parse({ ...result.style, status: 'unreviewed', version: 0 });
  validateEvidenceIds(project, proposal.evidenceParagraphIds);
  // 仅 notes 变化不改变图片指令（与直接编辑 notes 的规则一致）：保存备注，
  // 但保留当前审核状态/版本，以及已确认图片、抠像与阅读授权。
  if (!changedStyleContentExceptNotes(current, proposal)) {
    return touch({
      ...project,
      visualStyle: {
        ...proposal,
        status: current.status,
        version: current.version
      }
    });
  }
  // 真实视觉/证据/来源说明变化仍按既有保守策略撤销批准并递增版本。
  // sourceDescription 即使不进入图片提示词也属于证据来源说明，因此继续触发版本变化（有意保留）。
  return touch({
    ...project,
    visualStyle: {
      ...proposal,
      status: 'unreviewed',
      version: current.version + 1
    }
  });
}

export function applyDesignProposal(project: Project, result: CharacterDesignProposal): Project {
  if (result.projectId !== project.id) throw new Error('设计建议来自其他项目，已拒绝应用。');
  if (result.styleVersion !== project.visualStyle.version) {
    throw new Error('设计建议已过期：全书风格在此期间被修改，请重新生成建议。');
  }
  if (
    typeof result.reviewContextToken !== 'string'
    || !result.reviewContextToken.trim()
    || result.reviewContextToken !== designProposalContextToken(project, result.characterId)
  ) {
    throw new Error('设计建议已过期：审核说明（风格或角色设计 notes）在生成后被修改，请重新生成建议。');
  }
  return withCharacter(project, result.characterId, character => {
    if (result.designVersion !== character.visualDesign.version) {
      throw new Error('设计建议已过期：角色设计在此期间被修改，请重新生成建议。');
    }
    const current = character.visualDesign;
    const proposal = VisualDesignSchema.parse({ ...result.design, status: 'unreviewed', version: 0 });
    // 仅 designNotes 变化不改变图片指令：保存备注并保留审核状态/版本/图片/抠像/阅读授权。
    if (!changedDesignContentExceptNotes(current, proposal)) {
      return {
        ...character,
        visualDesign: {
          ...proposal,
          status: current.status,
          version: current.version
        }
      };
    }
    // 真实视觉设定变化继续撤销批准并递增版本。
    return {
      ...character,
      visualDesign: {
        ...proposal,
        status: 'unreviewed',
        version: current.version + 1
      }
    };
  });
}

function targetSlot(target: NormalizedTarget): string | null {
  if (target.kind === 'expression') return target.expression ?? null;
  if (target.kind === 'pose') return target.pose ?? null;
  if (target.kind === 'base') return null;
  return target.kind;
}

function expectedDependencyIds(project: Project, character: Character, target: NormalizedTarget): {
  baseId: string | null;
  referenceId: string | null;
} {
  if (target.kind === 'base') return { baseId: null, referenceId: null };
  const base = resolveApprovedBase(project, character);
  const reference = resolveApprovedReference(project, character, target.reference ?? 'base');
  return {
    baseId: base?.meta?.id ?? null,
    referenceId: reference?.meta?.id ?? null
  };
}

function assetMetaForGenerated(
  project: Project,
  character: Character | null,
  target: NormalizedTarget,
  dataUrl: string,
  prompt: string,
  dependencies: { baseId: string | null; referenceId: string | null },
  createdAt: string
): VisualAssetMeta {
  const styleVersion = project.visualStyle.version;
  const designVersion = character?.visualDesign.version ?? 0;
  const scene = target.type === 'scene' ? project.scenes.find(item => item.id === target.id) : undefined;
  const sceneVersion = scene?.promptVersion;
  const sceneKey = scene ? sceneBackgroundKeyDigest(scene) : undefined;
  const slot = targetSlot(target);
  return {
    id: assetId({
      kind: target.kind,
      slot,
      dataUrl,
      styleVersion,
      designVersion,
      baseId: dependencies.baseId,
      referenceId: dependencies.referenceId
    }) + (sceneVersion === undefined ? '' : `-p${sceneVersion}`)
      + (sceneKey === undefined ? '' : `-s${sceneKey}`),
    kind: target.kind,
    status: 'unreviewed',
    styleVersion,
    designVersion,
    ...(sceneVersion === undefined ? {} : { promptVersion: sceneVersion }),
    ...(sceneKey === undefined ? {} : { sceneKey }),
    baseId: dependencies.baseId,
    referenceId: dependencies.referenceId,
    createdAt,
    ...(scene ? { sourceOverride: !!scene.backgroundPromptOverride } : {}),
    sourcePrompt: scene?.prompt ?? (character && target.kind === 'base' ? characterPortraitDescription(character.visualDesign) : undefined),
    prompt
  };
}

/** 主进程与纯函数共用的生成资产构造器；ID 由内容与依赖版本确定。 */
export function createGeneratedAsset(
  project: Project,
  rawTarget: ImageTarget,
  dataUrl: string,
  prompt: string
): VisualAsset {
  if (!isValidDataImageUrl(dataUrl)) throw new Error('生成的图像数据无效（仅支持 32MB 内的 PNG/JPEG/WebP）');
  const target = normalizeImageTarget(rawTarget);
  if (target.type === 'scene') {
    if (!project.scenes.some(scene => scene.id === target.id)) throw new Error('场景不存在');
    return {
      dataUrl,
      meta: assetMetaForGenerated(project, null, target, dataUrl, prompt, { baseId: null, referenceId: null }, nowIso())
    };
  }
  const character = project.characters.find(item => item.id === target.id);
  if (!character) throw new Error('角色不存在');
  const dependencies = expectedDependencyIds(project, character, target);
  return {
    dataUrl,
    meta: assetMetaForGenerated(project, character, target, dataUrl, prompt, dependencies, nowIso())
  };
}

function existingCreatedAt(
  current: VisualAsset | null | undefined,
  nextId: string
): string | null {
  if (current?.meta && current.meta.id === nextId && current.meta.createdAt) return current.meta.createdAt;
  return null;
}

function includeAssetInArchiveScene(
  scene: { image: VisualAsset | null; imageArchive: VisualAsset[] },
  asset: VisualAsset
): void {
  const exists = scene.imageArchive.some(item =>
    asset.meta?.id ? item.meta?.id === asset.meta.id : item.dataUrl === asset.dataUrl
  );
  if (!exists) scene.imageArchive = [cloneAsset(asset), ...scene.imageArchive];
}

export function applyGeneratedAsset(
  project: Project,
  rawTarget: ImageTarget,
  result: {
    dataUrl: string;
    projectId: string;
    targetId: string;
    contextToken: string;
    kind: string;
    expression?: ExpressionType;
    pose?: PoseType;
    asset: VisualAsset;
  }
): Project {
  const target = normalizeImageTarget(rawTarget);
  if (result.projectId !== project.id) throw new Error('生成结果属于其他项目，已拒绝应用。');
  if (result.targetId !== target.id) throw new Error('生成结果的目标与当前请求不匹配。');
  if (result.kind !== target.kind) throw new Error(`生成结果类型 ${result.kind} 与目标类型 ${target.kind} 不匹配。`);
  if ((result.expression ?? null) !== (target.expression ?? null)) {
    throw new Error('生成结果的表情槽位与请求不一致。');
  }
  if ((result.pose ?? null) !== (target.pose ?? null)) {
    throw new Error('生成结果的姿态槽位与请求不一致。');
  }
  if (result.contextToken !== getGenerationContext(project, target)) {
    throw new Error('生成结果已过期：项目风格、设计、基准图或参考图在此期间发生变化，请重新生成。');
  }
  if (!result.asset || result.asset.dataUrl !== result.dataUrl) {
    throw new Error('生成结果缺少一致的图像资产数据。');
  }
  if (!isValidDataImageUrl(result.asset.dataUrl)) throw new Error('生成图像数据无效。');

  if (target.type === 'scene') {
    const index = project.scenes.findIndex(scene => scene.id === target.id);
    if (index < 0) throw new Error('场景不存在');
    if (sceneAssetIssue(project, result.asset)) throw new Error('此图与已标记异常的原图相同，已拒绝采用。');
    const scene = { ...project.scenes[index] };
    if (cgReferencesChanged(project,scene,result.asset)) throw new Error('特写参考已变化，已保留原图，请核对后再生成。');
    if (scene.image) includeAssetInArchiveScene(scene, scene.image);
    scene.image = createGeneratedAsset(project, target, result.dataUrl, result.asset.meta?.prompt ?? '');
    if (scene.image.meta && result.asset.meta) {
      scene.image.meta.generationModel = result.asset.meta.generationModel;
      if (scene.type==='illustration') {
        scene.image.meta.cgReferences=result.asset.meta.cgReferences;
        scene.image.meta.cgDirection=result.asset.meta.cgDirection;
      }
    }
    if (scene.image.meta && result.asset.meta?.promptTemplateVersion) {
      scene.image.meta.promptTemplateVersion = result.asset.meta.promptTemplateVersion;
    }
    // 同环境复用的来源仅作为审计信息保留；目标、版本与 sceneKey 仍由当前场景重新计算。
    if (scene.image.meta && result.asset.meta?.reusedFromSceneId) {
      scene.image.meta.reusedFromSceneId = result.asset.meta.reusedFromSceneId;
    }
    if (scene.image.meta && result.asset.meta?.backgroundVariantKey &&
        result.asset.meta.backgroundVariantKey === deriveBackgroundIdentity(project, scene)?.variantId) {
      scene.image.meta.backgroundVariantKey = result.asset.meta.backgroundVariantKey;
      scene.image.meta.generationProfile = result.asset.meta.generationProfile;
    }
    const scenes = project.scenes.slice();
    scenes[index] = scene;
    return touch({ ...project, scenes });
  }

  const character = project.characters.find(item => item.id === target.id);
  if (!character) throw new Error('角色不存在');
  const dependencies = expectedDependencyIds(project, character, target);
  const slot = targetSlot(target);
  const current = assetInSlot(character, target.kind, slot);
  let createdAt = nowIso();
  const requestedMeta = result.asset.meta;
  if (requestedMeta) {
    if (requestedMeta.baseId !== dependencies.baseId) {
      throw new Error('生成结果的基准图依赖与当前项目不一致，已拒绝应用。');
    }
    if (requestedMeta.referenceId !== dependencies.referenceId) {
      throw new Error('生成结果的参考图依赖与当前项目不一致，已拒绝应用。');
    }
  }
  const requiresCutout = target.type === 'character' &&
    (target.kind === 'base' || target.kind === 'expression' || target.kind === 'pose');
  // 只接受已验证并绑定到原始 dataUrl 的透明副本；绝不展开主进程/worker 返回的原始对象。
  const validatedCutout = requiresCutout
    ? sanitizePortraitCutout(result.dataUrl, result.asset.cutout)
    : undefined;
  if (requiresCutout && !validatedCutout) {
    throw new Error('生成结果缺少有效的本地透明立绘，已保留原有立绘；请检查本地抠像环境后重试。');
  }
  const generated = createGeneratedAsset(project, target, result.dataUrl, requestedMeta?.prompt ?? '');
  if (requestedMeta?.promptTemplateVersion) generated.meta!.promptTemplateVersion = requestedMeta.promptTemplateVersion;
  if (requestedMeta?.generationProfile) generated.meta!.generationProfile = requestedMeta.generationProfile;
  if (requestedMeta?.generationModel) generated.meta!.generationModel = requestedMeta.generationModel;
  const baseImage = target.kind !== 'base' ? resolveApprovedBase(project, character) : null;
  const referenceImage = target.kind !== 'base' ? resolveApprovedReference(project, character, target.reference ?? 'base') : null;
  if (baseImage && referenceImage) generated.meta!.portraitIdentityLock = {
    baseFingerprint: assetSourceFingerprint(baseImage.dataUrl),
    referenceFingerprint: assetSourceFingerprint(referenceImage.dataUrl)
  };
  if (validatedCutout) generated.cutout = validatedCutout;
  const stableCreatedAt = existingCreatedAt(current, generated.meta!.id);
  if (stableCreatedAt) createdAt = stableCreatedAt;
  generated.meta!.createdAt = createdAt;
  generated.meta!.status = 'unreviewed';

  return withCharacter(project, target.id, mutable => {
    const currentSlot = assetInSlot(mutable, target.kind, slot);
    if (currentSlot) archiveAsset(mutable, target.kind, slot, currentSlot);
    setAssetInSlot(mutable, target.kind, slot, generated);
    return mutable;
  });
}

function portraitLockMatches(project: Project, character: Character, asset: VisualAsset): boolean {
  const lock = asset.meta?.portraitIdentityLock;
  if (!lock) return true;
  const base = resolveApprovedBase(project, character);
  const references = [base, ...REFERENCE_SLOTS.map(slot => resolveApprovedReference(project, character, slot))];
  return !!base && assetSourceFingerprint(base.dataUrl) === lock.baseFingerprint &&
    references.some(ref => !!ref && ref.meta?.id === asset.meta?.referenceId &&
      assetSourceFingerprint(ref.dataUrl) === lock.referenceFingerprint);
}

function requireApprovedBase(project: Project, character: Character, forKind: AssetKind): VisualAsset & { meta: VisualAssetMeta } {
  const base = resolveApprovedBase(project, character);
  if (!base?.meta) {
    throw new Error(`${ASSET_KIND_LABELS[forKind]}需要先确认当前版本的基准图。`);
  }
  return base as VisualAsset & { meta: VisualAssetMeta };
}

function referenceMatchesApproved(
  project: Project,
  character: Character,
  referenceId: string | null
): boolean {
  if (!referenceId) return false;
  if (resolveApprovedBase(project, character)?.meta?.id === referenceId) return true;
  for (const slot of REFERENCE_SLOTS) {
    const asset = resolveApprovedReference(project, character, slot);
    if (asset?.meta?.id === referenceId) return true;
  }
  return false;
}

function legacyMeta(params: {
  kind: AssetKind;
  slot: string | null;
  dataUrl: string;
  styleVersion: number;
  designVersion: number;
  baseId: string | null;
  referenceId: string | null;
}): VisualAssetMeta {
  return {
    id: assetId(params),
    kind: params.kind,
    status: 'approved',
    styleVersion: params.styleVersion,
    designVersion: params.designVersion,
    baseId: params.baseId,
    referenceId: params.referenceId,
    createdAt: nowIso(),
    prompt: ''
  };
}

export function confirmCharacterAsset(
  project: Project,
  characterId: string,
  kind: AssetKind,
  slot?: string
): Project {
  const character = project.characters.find(item => item.id === characterId);
  if (!character) throw new Error(`角色不存在：${characterId}`);
  const normalized: NormalizedTarget = kind === 'expression'
    ? { type: 'character', id: characterId, kind, expression: slot as ExpressionType }
    : kind === 'pose'
      ? { type: 'character', id: characterId, kind, pose: slot as PoseType }
      : { type: 'character', id: characterId, kind };
  if (kind === 'expression' || kind === 'pose') normalizeImageTarget(normalized);
  const resolvedSlot = resolveKindSlot(normalized, slot ?? null);
  const asset = assetInSlot(character, kind, resolvedSlot);
  if (!asset) throw new Error(`未找到待确认的${ASSET_KIND_LABELS[kind]}资产。`);
  if (!isValidDataImageUrl(asset.dataUrl)) throw new Error('待确认资产图像数据无效。');

  if (project.visualStyle.status !== 'approved') {
    throw new Error('全书风格尚未审核通过，不能确认角色资产。');
  }
  if (kind === 'base') {
    if (character.visualDesign.status !== 'approved') {
      throw new Error('角色视觉设计尚未审核通过，不能确认基准图。');
    }
  } else {
    if (character.visualDesign.status !== 'approved') {
      throw new Error('角色视觉设计尚未审核通过，不能确认派生资产。');
    }
    requireApprovedBase(project, character, kind);
  }

  const dependencyBase = kind === 'base' ? null : resolveApprovedBase(project, character);
  const currentMeta = asset.meta;
  let approved: VisualAsset;
  if (currentMeta) {
    if (currentMeta.kind && currentMeta.kind !== kind) {
      throw new Error(`资产类型不匹配：槽位中为 ${currentMeta.kind}，请求确认 ${kind}。`);
    }
    if (
      currentMeta.styleVersion !== project.visualStyle.version ||
      currentMeta.designVersion !== character.visualDesign.version
    ) {
      throw new Error('资产版本已过期：风格或设计已更新，请重新生成/导入后再确认。');
    }
    if (kind !== 'base') {
      if (!dependencyBase?.meta?.id || currentMeta.baseId !== dependencyBase.meta.id) {
        throw new Error('资产的基准图依赖已过期或不匹配，请基于当前基准图重新生成。');
      }
      if (!referenceMatchesApproved(project, character, currentMeta.referenceId)) {
        throw new Error('资产的来源参考图已过期或未确认，请重新选择并生成。');
      }
      if (!portraitLockMatches(project, character, asset)) throw new Error('基准图或参考图内容已变化，请重新生成差分。');
    }
    approved = {
      dataUrl: asset.dataUrl,
      meta: { ...currentMeta, status: 'approved', kind }
    };
    const cutout = sanitizePortraitCutout(asset.dataUrl, asset.cutout);
    if (cutout) approved.cutout = cutout;
  } else {
    // 旧版无 meta 图片：用户明确确认时才补全当前版本与依赖 ID，仍不改变图片内容。
    const baseId = dependencyBase?.meta?.id ?? null;
    const referenceId = kind === 'base' ? null : baseId;
    approved = {
      dataUrl: asset.dataUrl,
      meta: legacyMeta({
        kind,
        slot: resolvedSlot,
        dataUrl: asset.dataUrl,
        styleVersion: project.visualStyle.version,
        designVersion: character.visualDesign.version,
        baseId,
        referenceId
      })
    };
    const cutout = sanitizePortraitCutout(asset.dataUrl, asset.cutout);
    if (cutout) approved.cutout = cutout;
  }

  return withCharacter(project, characterId, mutable => {
    if (kind === 'base' && approved.meta) approved.meta.identityFingerprint = assetSourceFingerprint(approved.dataUrl);
    setAssetInSlot(mutable, kind, resolvedSlot, approved);
    return mutable;
  });
}

export function attachImportedCharacterAsset(
  project: Project,
  characterId: string,
  kind: AssetKind,
  dataUrl: string,
  slot?: string
): Project {
  if (!isValidDataImageUrl(dataUrl)) throw new Error('导入图片无效（仅支持 32MB 内的 PNG/JPEG/WebP）。');
  const character = project.characters.find(item => item.id === characterId);
  if (!character) throw new Error(`角色不存在：${characterId}`);
  if (kind !== 'expression' && kind !== 'pose' && kind !== 'base' && !(REFERENCE_SLOTS as readonly string[]).includes(kind)) {
    throw new Error(`未知资产类型：${kind}`);
  }
  const target: NormalizedTarget = kind === 'expression'
    ? { type: 'character', id: characterId, kind, expression: slot as ExpressionType }
    : kind === 'pose'
      ? { type: 'character', id: characterId, kind, pose: slot as PoseType }
      : { type: 'character', id: characterId, kind };
  if (kind === 'expression' || kind === 'pose') normalizeImageTarget(target);
  const resolvedSlot = resolveKindSlot(target, slot ?? null);
  const base = kind === 'base' ? null : resolveApprovedBase(project, character);
  const baseId = base?.meta?.id ?? null;
  // 导入时默认以当前已确认基准图为来源；没有基准图则留空，确认阶段会明确拒绝。
  const referenceId = kind === 'base' ? null : baseId;
  const styleVersion = project.visualStyle.version;
  const designVersion = character.visualDesign.version;
  const id = assetId({
    kind,
    slot: resolvedSlot,
    dataUrl,
    styleVersion,
    designVersion,
    baseId,
    referenceId
  });
  const current = assetInSlot(character, kind, resolvedSlot);
  const createdAt = current?.meta?.id === id && current.meta.createdAt ? current.meta.createdAt : nowIso();
  const imported: VisualAsset = {
    dataUrl,
    meta: {
      id,
      kind,
      status: 'unreviewed',
      styleVersion,
      designVersion,
      baseId,
      referenceId,
      createdAt,
      prompt: `用户导入的${ASSET_KIND_LABELS[kind]}（未经模型生成，需人工确认）`
    }
  };
  return withCharacter(project, characterId, mutable => {
    const currentSlot = assetInSlot(mutable, kind, resolvedSlot);
    if (currentSlot) archiveAsset(mutable, kind, resolvedSlot, currentSlot);
    setAssetInSlot(mutable, kind, resolvedSlot, imported);
    return mutable;
  });
}

// Re-export useful pure types/helpers for the main process without extra imports.
export type { AssetKind, PoseType, ReferenceSlot, ArchivedAsset };
export { ArchivedAssetSchema };
