import { CLOUD_PROTOCOLS } from './cloud-images';
import { mediaInfo } from './media-ref';
import { z } from 'zod';
import { LayeredStoryState } from './layered-protocol';
import { WorldBibleSchema } from './worldbible-schema';
import { unpackBackgroundImages } from './unpack-backgrounds';
import {
  PROJECT_SCHEMA_VERSION,
  CHARACTER_PORTRAIT_EXPRESSIONS,
  ANALYSIS_CHUNK_PARAGRAPH_LIMIT,
  NOVEL_MAX_FILE_SIZE_BYTES,
  NOVEL_MAX_PARAGRAPHS,
  TEXT_ANALYSIS_TIMEOUT_MS,
  POSE_TYPES,
  ASSET_KINDS,
  REFERENCE_SLOTS
} from './constants';
import { PortraitCutoutSchema, cutoutMatchesSource, type PortraitCutout } from './portrait-cutout';
import {
  COMFY_DEFAULT_BASE_URL,
  COMFY_GENERATION_TIMEOUT_MS,
  COMFY_TEST_TIMEOUT_MS,
  COMFY_MAX_SEED,
  MOSS_EDIT_IMAGE_BINDING_INPUT,
  MOSS_EDIT_IMAGE_BINDING_NODE_ID,
  MOSS_EDIT_NEGATIVE_INPUT,
  MOSS_EDIT_NEGATIVE_NODE_ID,
  MOSS_EDIT_OUTPUT_NODE_ID,
  MOSS_EDIT_POSITIVE_INPUT,
  MOSS_EDIT_POSITIVE_NODE_ID,
  MOSS_EDIT_SEED_BINDING,
  MOSS_NEGATIVE_INPUT,
  MOSS_NEGATIVE_NODE_ID,
  MOSS_POSITIVE_INPUT,
  MOSS_POSITIVE_NODE_ID,
  MOSS_SEED_BINDINGS,
  MOSS_UPSCALED_OUTPUT_NODE_ID
} from './comfy-constants';

// ---------- Paragraph ----------
export const ParagraphSchema = z.object({
  id: z.string().regex(/^p-\d+$/),
  text: z.string(),
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative()
});
export type Paragraph = z.infer<typeof ParagraphSchema>;

// ---------- Chapter ----------
export const ChapterSchema = z.object({
  id: z.string().regex(/^ch-\d+$/),
  title: z.string(),
  paragraphStartIdx: z.number().int().nonnegative(),
  paragraphEndIdx: z.number().int().nonnegative()
});
export type Chapter = z.infer<typeof ChapterSchema>;

// ---------- Novel Source ----------
export const NovelSourceSchema = z.object({
  title: z.string(),
  encoding: z.enum(['utf-8', 'utf-8-bom', 'gb18030', 'utf-16le', 'utf-16be']),
  fullText: z.string(),
  paragraphs: z.array(ParagraphSchema).max(NOVEL_MAX_PARAGRAPHS),
  chapters: z.array(ChapterSchema)
});
export type NovelSource = z.infer<typeof NovelSourceSchema>;

// ---------- Review / visual pipeline ----------
export const ReviewStatusSchema = z.enum(['unreviewed', 'approved', 'edited', 'rejected']);
export type ReviewStatus = z.infer<typeof ReviewStatusSchema>;

export const CharacterPromptStatusSchema = ReviewStatusSchema;
export type CharacterPromptStatus = ReviewStatus;

export const PoseTypeSchema = z.enum(POSE_TYPES);
export type PoseType = z.infer<typeof PoseTypeSchema>;

export const ReferenceSlotSchema = z.enum(REFERENCE_SLOTS);
export type ReferenceSlot = z.infer<typeof ReferenceSlotSchema>;

export const AssetKindSchema = z.enum(ASSET_KINDS);
export type AssetKind = z.infer<typeof AssetKindSchema>;

export const VisualStyleSchema = z.object({
  genre: z.string().default(''),
  era: z.string().default(''),
  region: z.string().default(''),
  rendering: z.string().default(''),
  palette: z.string().default(''),
  lighting: z.string().default(''),
  texture: z.string().default(''),
  negativePrompt: z.string().default(''),
  notes: z.string().default(''),
  status: ReviewStatusSchema.default('unreviewed'),
  version: z.number().int().nonnegative().default(0),
  evidenceParagraphIds: z.array(z.string()).default([]),
  sourceDescription: z.string().default('')
});
export type VisualStyle = z.infer<typeof VisualStyleSchema>;

export const VisualDesignSchema = z.object({
  /** One renderable paragraph. The older fields are read only when this field is absent. */
  portraitPrompt: z.string().optional(),
  /** A local proposal, never an approval or a fact about the character. */
  pendingPortraitReview: z.literal(true).optional(),
  /** Outcome of the single background pass for a deferred portrait. No image consent. */
  portraitRepair: z.enum(['verified', 'exhausted']).optional(),
  age: z.string().default(''),
  face: z.string().default(''),
  hair: z.string().default(''),
  body: z.string().default(''),
  clothing: z.string().default(''),
  accessories: z.string().default(''),
  identityFeatures: z.string().default(''),
  avoid: z.string().default(''),
  designNotes: z.string().default(''),
  status: ReviewStatusSchema.default('unreviewed'),
  version: z.number().int().nonnegative().default(0)
});
export type VisualDesign = z.infer<typeof VisualDesignSchema>;

export const SceneAssetIssueTypeSchema = z.enum([
  'ui_contamination', 'unexpected_text', 'unexpected_character', 'wrong_asset_type', 'invalid_image'
]);
export type SceneAssetIssueType = z.infer<typeof SceneAssetIssueTypeSchema>;

/**
 * A visual fact that a reviewed background image actually contains, bound to
 * immutable source paragraphs. This describes the image content, not merely
 * the prompt or the scene's evidence. It only becomes authoritative after an
 * explicit human review (`applyAssetVisualFactsReview`).
 */
export const VisualFactSchema = z.object({
  id: z.string().min(1).max(120),
  description: z.string().max(400),
  /** Source paragraphs whose text must already be revealed before this fact may show. */
  evidenceParagraphIds: z.array(z.string().regex(/^p-\d+$/)).max(50).default([]),
  /** Optional precise quotes. Legacy paragraph-only entries still use paragraph ends. */
  evidenceRefs: z.array(z.object({
    paragraphId: z.string().regex(/^p-\d+$/),
    quote: z.string().min(1).max(400)
  })).max(50).optional()
});
export type VisualFact = z.infer<typeof VisualFactSchema>;

/**
 * Structured reveal metadata for one exact asset. `reviewedAssetId` and
 * `reviewedAssetDigest` bind the facts to specific image bytes; metadata that
 * does not match the asset is never trusted. `safeToShowAtOffset` is an
 * absolute UTF-16 source offset (the same unit as paragraph.start/end).
 */
export const AssetRevealMetadataSchema = z.object({
  visualFacts: z.array(VisualFactSchema).max(64).default([]),
  /** Earliest absolute source offset at which all reviewed facts are revealed. */
  safeToShowAtOffset: z.number().int().nonnegative().nullable().optional(),
  reviewStatus: z.enum(['manual', 'legacy']).default('manual'),
  reviewedAssetId: z.string().min(1).max(500).optional(),
  reviewedAssetDigest: z.string().min(1).max(200).optional(),
  reviewedAt: z.string().default('')
});
export type AssetRevealMetadata = z.infer<typeof AssetRevealMetadataSchema>;

export const CgReferenceSchema = z.object({
  kind: z.enum(['portrait','background','photo']),
  ownerId: z.string().min(1).max(120),
  assetId: z.string().max(200).optional(),
  fingerprint: z.string().min(1).max(200)
});
export type CgReference = z.infer<typeof CgReferenceSchema>;

export const VisualAssetMetaSchema = z.object({
  id: z.string().min(1),
  kind: z.string().default(''),
  status: ReviewStatusSchema.default('unreviewed'),
  styleVersion: z.number().int().nonnegative().default(0),
  designVersion: z.number().int().nonnegative().default(0),
  promptVersion: z.number().int().nonnegative().optional(),
  // User-editable prompt at generation, distinct from the submitted composed prompt.
  sourcePrompt: z.string().optional(),
  sourceOverride: z.boolean().optional(),
  promptTemplateVersion: z.string().max(80).optional(),
  /** 场景背景的内容指纹：环境数据 + 最终背景提示词；用于过期判断与同环境复用。 */
  sceneKey: z.string().optional(),
  /** 复用来源场景（仅记录同项目内的图片来源，不参与生成）。 */
  reusedFromSceneId: z.string().nullable().optional(),
  backgroundVariantKey: z.string().max(4096).optional(),
  generationProfile: z.string().max(4096).optional(),
  cgReferences: z.array(CgReferenceSchema).max(4).optional(),
  cgDirection: z.string().max(160).optional(),
  generationModel: z.string().max(200).optional(),
  identityFingerprint: z.string().min(1).max(200).optional(),
  portraitIdentityLock: z.object({
    baseFingerprint: z.string().min(1).max(200),
    referenceFingerprint: z.string().min(1).max(200)
  }).optional(),
  baseId: z.string().nullable().default(null),
  referenceId: z.string().nullable().default(null),
  createdAt: z.string().default(''),
  prompt: z.string().default(''),
  /** 图片采用方式：人工逐张确认，或由一次阅读计划确认后自动采用。 */
  approvalMode: z.enum(['manual', 'reading-plan']).optional(),
  /** Separate optional field so older releases can still open the project. */
  approvedByRepair: z.literal(true).optional(),
  /** 与此资产 ID + 图片字节绑定的可见内容事实；未审阅时不得提前展示。 */
  reveal: AssetRevealMetadataSchema.optional()
});
export type VisualAssetMeta = z.infer<typeof VisualAssetMetaSchema>;

// Normalized coordinates on the unmodified original. A manual adjustment travels
// with this particular image (including its archive), never with its replacement.
export const CameraSchema = z.object({
  focusX: z.number().min(0).max(1),
  focusY: z.number().min(0).max(1),
  zoom: z.number().min(1).max(5).default(1),
  text: z.enum(['auto','left','right','bottom','top']).default('auto'),
  fit: z.enum(['cover','contain','auto']).default('auto')
});
export type Camera = z.infer<typeof CameraSchema>;

export interface VisualAsset {
  camera?: Camera;
  dataUrl: string;
  /** Display-only transparent derivative; never used as generation/reference input. */
  cutout?: PortraitCutout;
  meta?: VisualAssetMeta;
}

const VisualAssetInputSchema = z.object({
  camera: CameraSchema.optional().catch(undefined),
  dataUrl: z.string().refine(url => url.startsWith('data:image/') || !!mediaInfo(url)),
  /** Display-only transparent derivative; never used as generation/reference input. */
  cutout: PortraitCutoutSchema.optional(),
  meta: VisualAssetMetaSchema.optional()
});

/**
 * Explicit output type keeps `cutout` optional on every parse branch. An
 * inferred union would make `asset.cutout` invalid on assets that had no
 * derivative, which is the legacy shape.
 */
export const VisualAssetSchema: z.ZodType<
  VisualAsset,
  z.ZodTypeDef,
  z.input<typeof VisualAssetInputSchema>
> = VisualAssetInputSchema.transform((asset): VisualAsset => {
  // 过期/外部伪造的裁切图不能阻止旧项目打开，也不能被继续采用。
  if (asset.cutout && !cutoutMatchesSource(asset.cutout, asset.dataUrl)) {
    return { dataUrl: asset.dataUrl, ...(asset.meta ? { meta: asset.meta } : {}) };
  }
  return asset;
});

/** 兼容旧字段名的别名：历史代码/旧项目均以 basePortrait 命名。 */
export const CharacterPortraitAssetSchema = VisualAssetSchema;
export type CharacterPortraitAsset = VisualAsset;

export const ArchivedAssetSchema = z.object({
  kind: AssetKindSchema,
  slot: z.string().nullable().default(null),
  asset: VisualAssetSchema,
  /** Retain the original image and approval record without adopting it into the surviving design. */
  mergedFromCharacterId: z.string().optional()
});
export type ArchivedAsset = z.infer<typeof ArchivedAssetSchema>;

export const ReferenceImagesSchema = z.object({
  front: VisualAssetSchema.nullable().default(null),
  side: VisualAssetSchema.nullable().default(null),
  back: VisualAssetSchema.nullable().default(null),
  face: VisualAssetSchema.nullable().default(null)
});
export type ReferenceImages = z.infer<typeof ReferenceImagesSchema>;

// ---------- Character ----------
export const CharacterAppearanceFactSchema = z.object({
  description: z.string(),
  evidenceParagraphIds: z.array(z.string()).default([])
});
export type CharacterAppearanceFact = z.infer<typeof CharacterAppearanceFactSchema>;

export const ReadingRoleSchema=z.object({
  name:z.string().trim().max(24).regex(/^[\p{L}\p{N}· _-]*$/u),
  speech:z.boolean(), narration:z.boolean(), carry:z.boolean().default(false),
  photo:VisualAssetSchema.optional()
});
export type ReadingRole=z.infer<typeof ReadingRoleSchema>;
export const SeriesInfoSchema = z.object({
  id:z.string().uuid(), title:z.string().trim().min(1).max(80), volume:z.number().int().positive().max(9999)
});
export type SeriesInfo = z.infer<typeof SeriesInfoSchema>;
export const CharacterSchema = z.object({
  readingRole:ReadingRoleSchema.optional(),
  seriesIdentity:z.string().min(1).max(260).optional(),
  seriesLocalId:z.string().uuid().optional(),
  independentLook:z.boolean().optional(),
  id: z.string().regex(/^char-[a-z0-9-]+$/),
  name: z.string(),
  aliases: z.array(z.string()).default([]),
  /** 原文已核对或用户已确认，可跨窗口用于身份归并的别名。 */
  resolvedAliases: z.array(z.string()).optional(),
  artDraft: z.string().optional(),
  mergedNames: z.array(z.string()).optional(),
  appearanceFacts: z.array(CharacterAppearanceFactSchema).default([]),
  /** Exclusive original paragraph index for facts allowed in the first-look portrait. */
  baseAppearanceBefore: z.number().int().positive().optional(),
  visualSuggestions: z.array(z.string()).default([]),
  unknowns: z.array(z.string()).default([]),
  prompt: z.string().default(''),
  promptStatus: CharacterPromptStatusSchema.default('unreviewed'),
  promptVersion: z.number().int().default(0),
  basePortrait: VisualAssetSchema.nullable().default(null),
  expressionPortraits: z.record(z.enum(CHARACTER_PORTRAIT_EXPRESSIONS), VisualAssetSchema.nullable()).default({}),
  visualDesign: VisualDesignSchema.default({}),
  referenceImages: ReferenceImagesSchema.default({}),
  posePortraits: z.record(PoseTypeSchema, VisualAssetSchema.nullable()).default({}),
  readingPose: z.union([PoseTypeSchema, z.literal('base')]).default('base'),
  /** 被替换但保留的用户图片（不参与生成，只用于数据保全）。 */
  assetArchive: z.array(ArchivedAssetSchema).default([])
});
export type Character = z.infer<typeof CharacterSchema>;

// ---------- Scene ----------
export const SceneEvidenceRefSchema = z.object({
  paragraphId: z.string(),
  quote: z.string()
});
export type SceneEvidenceRef = z.infer<typeof SceneEvidenceRefSchema>;

export const SceneTypeSchema = z.enum(['background', 'illustration']);
export type SceneType = z.infer<typeof SceneTypeSchema>;
export const SceneNarrativeFrameSchema = z.enum(['current', 'reported', 'flashback', 'dream', 'mentioned']);
export type SceneNarrativeFrame = z.infer<typeof SceneNarrativeFrameSchema>;

/**
 * The grounded outcome of one analysis window:
 * - continue: the current verified location carries into this window;
 * - change: a new physical location is established (possibly without an asset yet);
 * - undetermined: no grounded continuation and no grounded new location;
 * - intentional_blank: the source explicitly asks for darkness/illegibility.
 *
 * Older projects only have `sceneDisposition`; compatibility mapping lives in
 * `presentation-scene.ts` and never rewrites persisted history.
 */
export const SceneContinuitySchema = z.enum(['continue', 'change', 'undetermined', 'intentional_blank']);
export type SceneContinuity = z.infer<typeof SceneContinuitySchema>;

export const ScenePromptStatusSchema = ReviewStatusSchema;
export type ScenePromptStatus = ReviewStatus;

export const SceneImageAssetSchema = z.object({
  camera: CameraSchema.optional().catch(undefined),
  dataUrl: z.string().refine(url => url.startsWith('data:image/') || !!mediaInfo(url)),
  meta: VisualAssetMetaSchema.optional()
});
export type SceneImageAsset = z.infer<typeof SceneImageAssetSchema>;

/**
 * 场景背景的“环境专用”数据：只描述地点、空间、家具/环境物件、氛围、光线与材质。
 * 人物、动作、对话与服装属于叙事元数据或角色设计，绝不写进这里。
 * 旧项目没有该字段；缺失时由显式“阅读准备”就地补全，打开/保存不会联网。
 */
export const SceneEnvironmentSchema = z.object({
  /** 纯环境画面描述（无人物、无动作）。 */
  description: z.string().default(''),
  /** 空间结构、家具/建筑布局。 */
  layout: z.string().default(''),
  /** 摄影取景与环境构图。 */
  camera: z.string().default(''),
  cameraComposition: z.object({
    shotType: z.enum(['wide', 'medium', 'detail']).optional(),
    cameraAngle: z.enum(['eye_level', 'high', 'low']).optional(),
    focalPosition: z.enum(['left', 'center', 'right']).optional(),
    foregroundDensity: z.enum(['low', 'normal', 'high']).optional(),
    lowerAreaDensity: z.enum(['low', 'normal', 'high']).optional()
  }).optional(),
  /** 只属于环境的真实家具与场景物件；角色穿戴/手持物不在此列。 */
  objects: z.array(z.string()).default([]),
  /** 环境氛围状态，如安静、空置、雨声。 */
  ambient: z.string().default(''),
  timeOfDay: z.string().default(''),
  lighting: z.string().default(''),
  weather: z.string().default(''),
  /** 有原文依据的建筑/家具材质。 */
  materials: z.array(z.string()).default([]),
  /** 与原文事实分开记录的视觉补全，不伪装为原文事实。 */
  inferredAdditions: z.array(z.string()).default([])
});
export type SceneEnvironment = z.infer<typeof SceneEnvironmentSchema>;

export const BackgroundVisualSchema = z.object({
  layoutFacts: z.array(z.string().max(300)).max(64).default([]),
  environmentState: z.string().max(400).default(''),
  visibleObjects: z.array(z.string().max(300)).max(64).default([]),
  timeOfDay: z.string().max(160).default(''),
  weather: z.string().max(160).default(''),
  lighting: z.string().max(300).default(''),
  camera: z.string().max(300).default('')
});
export type BackgroundVisual = z.infer<typeof BackgroundVisualSchema>;

export const CgRoleSchema = z.object({
  characterId: z.string().trim().min(1).max(120),
  action: z.string().trim().max(100).default(''),
  position: z.string().trim().max(60).default(''),
  importance: z.enum(['primary','supporting']).default('primary')
});
export type CgRole = z.infer<typeof CgRoleSchema>;

export const SceneSchema = z.object({
  id: z.string().regex(/^scene-\d+$/),
  paragraphStartIdx: z.number().int().nonnegative(),
  paragraphEndIdx: z.number().int().nonnegative(),
  summary: z.string().default(''),
  timeOfDay: z.string().default(''),
  location: z.string().default(''),
  locationId: z.string().regex(/^loc-[a-z0-9-]{1,100}$/).nullable().optional(),
  locationCanonicalName: z.string().max(240).optional(),
  locationAliases: z.array(z.string().max(240)).max(24).optional(),
  locationAuthority: z.literal('manual').optional(),
  backgroundVisual: BackgroundVisualSchema.optional(),
  backgroundPromptOverride: z.boolean().optional(),
  imageReplacementReviewRequired: z.boolean().optional(),
  lighting: z.string().default(''),
  composition: z.string().default(''),
  requiredObjects: z.array(z.string()).default([]),
  presentCharacters: z.array(z.string()).default([]),
  evidenceRefs: z.array(SceneEvidenceRefSchema).default([]),
  inferredAdditions: z.array(z.string()).default([]),
  /** 背景生图只读取该环境数据；叙事字段仍用于选角、证据与故事展示。 */
  environment: SceneEnvironmentSchema.optional(),
  prompt: z.string().default(''),
  promptStatus: ScenePromptStatusSchema.default('unreviewed'),
  promptVersion: z.number().int().default(0),
  type: SceneTypeSchema.default('background'),
  narrativeFrame: SceneNarrativeFrameSchema.optional(),
  /** Verbatim current-narrator evidence for entering this setting or its new visual state. */
  transitionEvidence: SceneEvidenceRefSchema.optional(),
  /** A locally recovered setting is never a standing generation authorization. */
  recoveredLocation: z.literal(true).optional(),
  /** A possible location inside a gap, never a confirmed switch by itself. */
  coverageReview: z.literal(true).optional(),
  // Independent of artwork approval. Rechecked against the immutable source on use.
  settingReview: z.object({
    verdict: z.enum(['place','mention']), location: z.string().min(1).max(100),
    evidence: SceneEvidenceRefSchema
  }).optional(),
  settingRole: z.enum(['establish', 'continue', 'insert', 'restore']).optional(),
  compositionHint: CameraSchema.optional().catch(undefined),
  // Undefined = legacy/infer. An empty list is an intentional shot without actors.
  cgCast: z.array(CgRoleSchema).max(8).optional(),
  cgCastManual: z.literal(true).optional(),
  cgBackground: z.string().regex(/^(off|scene-\d+)$/).optional(),
  cgPresentation: z.enum(['full', 'overlay', 'closeup']).optional(),
  /** 由分析阶段自动选出的重点画面特写；与手工剧情 CG 区分。 */
  closeup: z.boolean().optional(),
  closeupBeat: z.object({
    kind: z.enum(['clue','shock','surveillance','memory','dream','emotion','climax']),
    origin: z.enum(['director','shot','local']),
    score: z.number().min(0).max(100),
    reviewed: z.boolean().default(false),
    issue: z.string().max(180).optional(),
    event: z.object({
      category: z.enum(['horror','debut','vista','suspense','discovery','twist','danger','emotion','hero','wonder']),
      stage: z.enum(['setup','conceal','reveal','moment']),
      thread: z.string().max(120),
      prior: z.array(SceneEvidenceRefSchema).max(2),
      scores: z.tuple([z.number(),z.number(),z.number(),z.number(),z.number(),z.number()])
    }).optional()
  }).optional(),
  closeupFocus: z.string().trim().max(80).optional(),
  /** The bounded automatic rewrite failed. Explicit retry or a new proposal may clear it. */
  promptRepairFailed: z.literal(true).optional(),
  artDraft: z.string().optional(),
  image: SceneImageAssetSchema.nullable().default(null),
  /** 被替换的场景图片保留备份，避免编辑时丢失用户素材。 */
  imageArchive: z.array(VisualAssetSchema).default([])
});
export type Scene = z.infer<typeof SceneSchema>;

export const VisualShotKindSchema = z.enum([
  'establishing', 'dialogue', 'character_focus', 'object_focus', 'event_cg', 'atmosphere', 'keep_current_shot'
]);
const ShotAnchorSchema = SceneEvidenceRefSchema.extend({
  paragraphId: z.string().regex(/^p-\d+$/),
  quote: z.string().min(1).max(400)
});
const ShotDirectionFields = {
  narrativeLayer: SceneNarrativeFrameSchema,
  kind: VisualShotKindSchema,
  focus: z.string().trim().min(1).max(80).optional(),
  characterId: z.string().max(120).optional(),
  sceneId: z.string().regex(/^scene-\d+$/).optional(),
  exitAction: z.enum(['restore_scene', 'neutral']).default('restore_scene')
};
export const VisualShotProposalSchema = z.object({
  ...ShotDirectionFields,
  start: ShotAnchorSchema,
  end: ShotAnchorSchema,
  evidence: z.array(ShotAnchorSchema).max(12).default([])
});
export const VisualShotSchema = VisualShotProposalSchema.extend({
  id: z.string().max(180),
  sourceStartOffset: z.number().int().nonnegative(),
  sourceEndOffset: z.number().int().positive()
});
export type VisualShotProposal = z.infer<typeof VisualShotProposalSchema>;
export type VisualShot = z.infer<typeof VisualShotSchema>;

// ---------- Dialogue line (analysis result) ----------
export const DialogueSegmentSchema = z.object({
  /** 旁白、对白与心理活动；旧项目只会出现前两种。 */
  type: z.enum(['narration', 'dialogue', 'inner_monologue']),
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
  speakerId: z.string().nullable().default(null),
  speakerName: z.string().nullable().default(null),
  emotion: z.string().nullable().default(null),
  /** 可选动作元数据（如 stand_up），绝不是原文或对白文本。 */
  action: z.string().nullable().optional(),
  /** 可选的模型/分析说明，仅用于诊断，不参与显示。 */
  reason: z.string().nullable().optional()
});
export type DialogueSegment = z.infer<typeof DialogueSegmentSchema>;

/**
 * 模型对“原文候选片段”的演出标注（V0.2.5）。
 *
 * `fragmentId` 必须逐字取自用户消息中的锚点目录；它是应用拥有的稳定版本化
 * ID（包含段落 ID 与绝对原文单元身份），不是模型自行计算的偏移。可选的
 * `boundary` 只允许在该候选内部用原文中唯一出现的逐字文本或目录内候选 ID
 * 收窄边界；模型永远不需要输出数字偏移。
 */
export const DialogueAnchorTypeSchema = z.enum(['narration', 'dialogue', 'inner_monologue']);
export type DialogueAnchorType = z.infer<typeof DialogueAnchorTypeSchema>;

export const DialogueAnchorBoundarySchema = z.object({
  /** 候选片段内部逐字、唯一存在的原文文本（有界长度）。 */
  quote: z.string().min(1).max(400).optional(),
  /** 显式起止候选 ID（必须属于同一候选内部）。 */
  startAnchorId: z.string().min(1).max(240).optional(),
  endAnchorId: z.string().min(1).max(240).optional(),
  /** 或使用目录内连续的候选 ID 列表。 */
  spanIds: z.array(z.string().min(1).max(240)).min(1).max(100).optional()
});
export type DialogueAnchorBoundary = z.infer<typeof DialogueAnchorBoundarySchema>;

export const DialogueAnchorSchema = z.object({
  /** 目录候选 ID；与 quote 至少提供一个。 */
  fragmentId: z.string().min(1).max(240).optional(),
  /**
   * 直接引用当前段落原文中的唯一逐字片段。用于无引号对白、长职务说话人
   * 或目录无法预切的剧本行；应用只负责定位偏移，绝不把模型文本当作原文。
   */
  quote: z.string().min(1).max(400).optional(),
  type: DialogueAnchorTypeSchema,
  speakerId: z.string().nullable().optional(),
  speakerName: z.string().nullable().optional(),
  emotion: z.string().nullable().optional(),
  action: z.string().nullable().optional(),
  boundary: DialogueAnchorBoundarySchema.optional()
}).refine(anchor => Boolean(anchor.fragmentId || anchor.quote), {
  message: '对话锚点必须提供 fragmentId 或原文 quote'
});
export type DialogueAnchor = z.infer<typeof DialogueAnchorSchema>;

export const PresentationDiagnosticStatusSchema = z.enum(['repaired', 'degraded', 'needs_review']);
export type PresentationDiagnosticStatus = z.infer<typeof PresentationDiagnosticStatusSchema>;

/** 应用拥有的演出诊断；只用于界面提示，绝不参与显示文本。 */
export const PresentationDiagnosticSchema = z.object({
  status: PresentationDiagnosticStatusSchema,
  reason: z.string().min(1).max(400)
});
export type PresentationDiagnostic = z.infer<typeof PresentationDiagnosticSchema>;

export const DialogueLineSchema = z.object({
  paragraphId: z.string(),
  speakerId: z.string().nullable(),
  speakerName: z.string().nullable(),
  emotion: z.string().nullable(),
  isNarration: z.boolean().default(false),
  isInternalThought: z.boolean().default(false),
  presentationIssue: z.literal('invalid_segments').optional(),
  segments: z.array(DialogueSegmentSchema).min(1).max(1000).optional(),
  anchors: z.array(DialogueAnchorSchema).max(2000).optional(),
  /** 本地修复/降级结果；由应用生成，模型输入中的同名字段会被丢弃。 */
  presentationDiagnostic: PresentationDiagnosticSchema.optional()
});
export type DialogueLine = z.infer<typeof DialogueLineSchema>;

export const VisualStyleProposalSchema = z.object({
  projectId: z.string(),
  sourceVersion: z.number().int().nonnegative(),
  /**
   * 生成时快照的审核上下文摘要（notes）。版本只覆盖会影响图片的内容，
   * 仅备注编辑不会改变版本；该令牌用于阻止旧提案覆盖用户刚写的备注。
   */
  reviewContextToken: z.string().min(1),
  style: VisualStyleSchema
});
export type VisualStyleProposal = z.infer<typeof VisualStyleProposalSchema>;

export const CharacterDesignProposalSchema = z.object({
  projectId: z.string(),
  characterId: z.string(),
  styleVersion: z.number().int().nonnegative(),
  designVersion: z.number().int().nonnegative(),
  /** 生成时快照的审核上下文摘要（风格 notes + 角色 designNotes），不进入项目存储或图片提示词。 */
  reviewContextToken: z.string().min(1),
  design: VisualDesignSchema
});
export type CharacterDesignProposal = z.infer<typeof CharacterDesignProposalSchema>;

// ---------- Reading plan (reading-first default flow) ----------
export const ReadingPlanStatusSchema = z.enum(['empty', 'draft', 'approved']);
export type ReadingPlanStatus = z.infer<typeof ReadingPlanStatusSchema>;

export const ReadingPlanSchema = z.object({
  status: ReadingPlanStatusSchema.default('empty'),
  /** 已准备/已批准的阅读范围（endIdx 为不含）。 */
  startIdx: z.number().int().nonnegative().default(0),
  endIdx: z.number().int().nonnegative().default(0),
  styleVersion: z.number().int().nonnegative().default(0),
  designVersions: z.record(z.number().int().nonnegative()).default({}),
  /** 旧计划没有此字段，新确认的计划包含无移动动词的地点证据。 */
  backgroundRuleVersion: z.union([z.literal(2), z.literal(3), z.literal(4)]).optional(),
  sceneVersions: z.record(z.number().int().nonnegative()).default({}),
  /** 本次确认跳过的画面。没有对应的生图授权，修复后需单独确认。 */
  deferredSceneIds: z.array(z.string()).optional(),
  /** 已确认场景的环境内容 + 背景提示词指纹；环境数据变化会立即撤销 consent。 */
  sceneKeys: z.record(z.string()).default({}),
  /** 自动特写的提示词版本；只覆盖当前计划窗口内由分析选出的特写。 */
  closeupVersions: z.record(z.number().int().nonnegative()).optional(),
  autoContinue: z.boolean().default(true),
  paused: z.boolean().default(false),
  approvedAt: z.string().nullable().default(null)
});
export type ReadingPlan = z.infer<typeof ReadingPlanSchema>;

// ---------- Project ----------
export const ReadingModeSchema = z.enum(['instant', 'continuous', 'production', 'text']);
export type ReadingMode = z.infer<typeof ReadingModeSchema>;
// Persist the model's source-bound decisions, never the derived lookup offsets.
export const DirectionRowSchema = z.object({
  // Only written by the local source splitter, never accepted as a model offset.
  fragmentStart: z.number().int().positive().optional(),
  from: z.number().int().nonnegative(), to: z.number().int().positive(),
  kind: z.enum(['establish', 'continue', 'insert', 'restore', 'blank', 'unknown']),
  frame: z.enum(['current', 'reported', 'flashback', 'dream']),
  sceneId: z.string().regex(/^scene-\d+$/).nullable(),
  location: z.string().max(100),
  quote: z.string().min(1).max(400),
  reason: z.string().trim().min(1).max(200)
});
export type DirectionRow = z.infer<typeof DirectionRowSchema>;
// Text only. This plan can span many output batches and is never sent to the reader.
export const BookDirectionSchema = z.object({
  start:z.number().int().nonnegative(), end:z.number().int().positive(), source:z.string(),
  summary:z.string().max(1500), style:z.string().max(400),
  rows:z.array(DirectionRowSchema.omit({sceneId:true})).min(1).max(NOVEL_MAX_PARAGRAPHS),
  cast:z.array(z.object({at:z.number().int().nonnegative(),name:z.string().min(1).max(100),
    presence:z.enum(['present','mentioned','unknown']), aliases:z.array(z.string().max(100)).max(16),
    appearance:z.array(z.string().max(60)).max(20)})).max(2000),
  beats:z.array(z.object({at:z.number().int().nonnegative(), focus:z.string().min(1).max(200)})).max(2000),
  checked:z.boolean(), digest:z.string()
});
export type BookDirection = z.infer<typeof BookDirectionSchema>;
export const DirectionWindowSchema = z.object({
  start: z.number().int().nonnegative(), end: z.number().int().positive(),
  source: z.string().max(80), rows: z.array(DirectionRowSchema).min(1).max(NOVEL_MAX_PARAGRAPHS)
});
export type DirectionWindow = z.infer<typeof DirectionWindowSchema>;

// Derived, versioned index. Never trust serialized offsets as evidence or model consent.
const SceneTimelineSchema = z.object({
  version: z.literal(1),
  spans: z.array(z.object({
    sceneId: z.string().nullable(),
    directed: z.boolean().optional(),
    frame: SceneNarrativeFrameSchema,
    kind: z.enum(['establish', 'continue', 'insert', 'restore', 'blank', 'unknown']),
    start: z.number().int().nonnegative(), end: z.number().int().positive(),
    from: z.number().int().nonnegative(), to: z.number().int().positive(),
    returnTo: z.string().nullable().optional(),
    setting: z.object({place:z.string().max(100),near:z.string().max(100).optional(),at:z.number().int().nonnegative()}).optional(),
    reason: z.string().max(300).optional()
  })),
  windows: z.array(z.object({
    start: z.number().int(), end: z.number().int(), sceneId: z.string().nullable(),
    previousSceneId: z.string().nullable(), exitFrame: SceneNarrativeFrameSchema,
    continuity: SceneContinuitySchema
  }))
});
export type SceneTimeline = z.infer<typeof SceneTimelineSchema>;
export const SeriesSchema = SeriesInfoSchema.extend({
  cast:z.array(z.object({
    key:z.string().min(1).max(260), volume:SeriesInfoSchema.shape.volume,
    name:z.string(), aliases:z.array(z.string()), prompt:z.string(),
    age:z.string(), clothing:z.string(), features:z.array(z.string()),
    role:ReadingRoleSchema.optional(),
    base:VisualAssetSchema.nullable(), expressions:CharacterSchema.shape.expressionPortraits
  })).default([])
});
export type Series = z.infer<typeof SeriesSchema>;
export const ProjectSchema = z.object({
  series:SeriesSchema.optional(),
  closeupDensity: z.enum(['sparse','smart','rich']).optional(),
  closeupWindows: z.array(z.object({
    start: z.number().int().nonnegative(), end: z.number().int().positive(),
    budget: z.number().int().nonnegative(), selected: z.number().int().nonnegative(),
    rejected: z.number().int().nonnegative(), pending: z.number().int().nonnegative(),
    reasons: z.record(z.number().int().nonnegative()).optional(),
    state: z.enum(['complete','fallback','empty','retry'])
  })).optional(),
  bookDirection: z.array(BookDirectionSchema).max(NOVEL_MAX_PARAGRAPHS).optional().catch(undefined),
  sceneDirection: z.array(DirectionWindowSchema).max(NOVEL_MAX_PARAGRAPHS).optional().catch(undefined),
  sceneTimeline: SceneTimelineSchema.optional().catch(undefined),
  // Local repairs are references to previously established scenes, checked again against the source on every rebuild.
  sceneReturns: z.array(z.object({ sceneId: z.string(), evidence: SceneEvidenceRefSchema })).optional().catch(undefined),
  // Save As forks storage without changing the logical id used by in-flight analysis.
  instanceId: z.string().uuid().optional(),
  readingMode: ReadingModeSchema.optional(),
  spoilerProtection: z.boolean().optional(),
  // Absent on earlier releases: never infer permission to buy distant images from autoContinue.
  continuousArt: z.enum(['nearby', 'all']).optional(),
  schemaVersion: z.literal(PROJECT_SCHEMA_VERSION),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  id: z.string(),
  name: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  novel: NovelSourceSchema,
  characters: z.array(CharacterSchema).default([]),
  scenes: z.array(SceneSchema).default([]),
  visualShots: z.array(VisualShotSchema).optional(),
  storyState: LayeredStoryState.optional(),
  worldBible: WorldBibleSchema.optional(),
  sceneAssetIssues: z.record(z.object({
    type: SceneAssetIssueTypeSchema,
    note: z.string().max(300),
    reportedAt: z.string()
  })).optional(),
  dialogueLines: z.array(DialogueLineSchema).default([]),
  visualStyle: VisualStyleSchema.default({}),
  analysisHistory: z.array(z.object({
    timestamp: z.string(),
    chunkStartIdx: z.number().int(),
    chunkEndIdx: z.number().int(),
    success: z.boolean(),
    errorMessage: z.string().nullable(),
    sceneDisposition: z.enum(['scenes', 'continues', 'unknown']).optional(),
    sceneContinuity: SceneContinuitySchema.optional()
  })).default([]),
  readingProgress: z.object({
    // UTF-16 offsets into the immutable novel. Older projects only have the paragraph index.
    finished: z.boolean().optional(),
    // Disjoint UTF-16 intervals actually displayed, excluding the end offset.
    readRanges: z.array(z.tuple([z.number().int().nonnegative(), z.number().int().positive()])).optional(),
    liveSourceStart: z.number().int().nonnegative().optional(),
    furthestSourceStart: z.number().int().nonnegative().optional(),
    paragraphIdx: z.number().int().nonnegative().default(0),
    timestamp: z.string().nullable().default(null)
  }).default({}),
  /** 阅读优先模式的一次性确认计划；旧项目默认空计划。 */
  // Saved progress is informational. Only a new user confirmation authorizes requests.
  repairJob: z.object({
    state: z.enum(['running','stopped','partial','complete']),
    scope: z.enum(['reading','approved','all']),
    ids: z.array(z.string()),
    remaining: z.array(z.string()),
    manual: z.boolean(), verify: z.boolean(),
    smart: z.boolean().optional(),
    reviewRemaining: z.array(z.string()).optional(),
    extraBackgrounds: z.array(z.string()).optional(),
    failures: z.array(z.object({id:z.string(), reason:z.string().max(200)})),
    updatedAt: z.string()
  }).optional(),
  readingPlan: ReadingPlanSchema.default({})
});
export type Project = z.infer<typeof ProjectSchema>;

// ---------- Settings ----------
export const TextProviderProtocolSchema = z.enum(['openai-chat', 'anthropic-messages']);
export type TextProviderProtocol = z.infer<typeof TextProviderProtocolSchema>;

export const ImageProviderProtocolSchema = z.enum(['openai-images', 'comfyui', ...CLOUD_PROTOCOLS]);
export type ImageProviderProtocol = z.infer<typeof ImageProviderProtocolSchema>;

export const ComfyUIConfigSchema = z.object({
  baseUrl: z.string().url().default(COMFY_DEFAULT_BASE_URL),
  timeoutMs: z.number().int().positive().max(3600000).default(COMFY_GENERATION_TIMEOUT_MS),
  testTimeoutMs: z.number().int().positive().max(120000).default(COMFY_TEST_TIMEOUT_MS),
  workflowSource: z.enum(['builtin', 'imported']).default('builtin'),
  workflow: z.record(z.unknown()).nullable().default(null),
  /** 内置模板选择：文生图或原生参考图编辑。 */
  preset: z.enum(['moss-t2i', 'moss-edit']).default('moss-t2i'),
  positiveNodeId: z.string().default(MOSS_POSITIVE_NODE_ID),
  positiveInput: z.string().default(MOSS_POSITIVE_INPUT),
  negativeNodeId: z.string().default(MOSS_NEGATIVE_NODE_ID),
  negativeInput: z.string().default(MOSS_NEGATIVE_INPUT),
  outputNodeId: z.string().default(MOSS_UPSCALED_OUTPUT_NODE_ID),
  seedBindings: z.array(z.object({ nodeId: z.string(), input: z.string() }))
    .default(() => MOSS_SEED_BINDINGS.map(item => ({ ...item }))),
  seedMode: z.enum(['random', 'fixed']).default('random'),
  fixedSeed: z.number().int().nonnegative().max(COMFY_MAX_SEED, '种子须在 0 到 4294967295 之间').default(0),
  /** LoadImage 输入绑定；参考图上传后注入这些字段。 */
  imageBindings: z.array(z.object({ nodeId: z.string(), input: z.string() })).default([])
});
export type ComfyUIConfig = z.infer<typeof ComfyUIConfigSchema>;

export const MOSS_EDIT_DEFAULT_CONFIG = {
  preset: 'moss-edit' as const,
  baseUrl: COMFY_DEFAULT_BASE_URL,
  workflowSource: 'builtin' as const,
  positiveNodeId: MOSS_EDIT_POSITIVE_NODE_ID,
  positiveInput: MOSS_EDIT_POSITIVE_INPUT,
  negativeNodeId: MOSS_EDIT_NEGATIVE_NODE_ID,
  negativeInput: MOSS_EDIT_NEGATIVE_INPUT,
  outputNodeId: MOSS_EDIT_OUTPUT_NODE_ID,
  seedBindings: [{ nodeId: MOSS_EDIT_SEED_BINDING.nodeId, input: MOSS_EDIT_SEED_BINDING.input }],
  imageBindings: [{ nodeId: MOSS_EDIT_IMAGE_BINDING_NODE_ID, input: MOSS_EDIT_IMAGE_BINDING_INPUT }]
};

export const TextProviderConfigSchema = z.object({
  contextTokens: z.number().int().min(8192).max(4000000).optional(),
  thinkingMode: z.enum(['auto', 'disabled', 'enabled']).optional(),
  protocol: TextProviderProtocolSchema.default('openai-chat'),
  baseUrl: z.string().url().default('https://api.openai.com/v1'),
  model: z.string().default(''),
  maxTokens: z.number().int().positive().default(4096),
  timeoutMs: z.number().int().positive().default(TEXT_ANALYSIS_TIMEOUT_MS),
  useMaxCompletionTokens: z.boolean().default(false),
  jsonMode: z.enum(['none', 'json_object']).default('json_object'),
  anthropicVersion: z.string().default('2023-06-01')
});
export type TextProviderConfig = z.infer<typeof TextProviderConfigSchema>;

export const ImageProviderConfigSchema = z.object({
  enabled: z.boolean().default(false),
  protocol: ImageProviderProtocolSchema.default('openai-images'),
  arkReferences: z.boolean().optional(),
  cloudModel: z.string().max(100).optional(),
  cloudTimeoutMs: z.number().int().min(30000).max(600000).optional(),
  baseUrl: z.string().url().default('https://api.openai.com/v1'),
  model: z.string().default(''),
  size: z.string().default('1024x1024'),
  timeoutMs: z.number().int().positive().default(60000),
  omitResponseFormat: z.boolean().default(false),
  useUrlResponse: z.boolean().default(false),
  comfyui: ComfyUIConfigSchema.default({}),
  /** 独立的参考图编辑配置；不沿用文生图（T2I）的设置。 */
  comfyuiReference: ComfyUIConfigSchema.default(MOSS_EDIT_DEFAULT_CONFIG)
});
export type ImageProviderConfig = z.infer<typeof ImageProviderConfigSchema>;

/**
 * 默认阅读引擎。V0.2.0 起 Ren'Py 实时阅读器为默认；经典阅读器保留为
 * 兼容与故障降级方案。旧设置文件没有该字段时按 `live` 读取，不迁移文件。
 */
export const ReadingEngineSchema = z.enum(['live', 'classic']);
export type ReadingEngine = z.infer<typeof ReadingEngineSchema>;

export const AppSettingsSchema = z.object({
  schemaVersion: z.literal(1),
  /** 默认阅读引擎：live = Ren'Py 实时阅读，classic = 2VN 经典阅读器。 */
  readingEngine: ReadingEngineSchema.default('live'),
  separateReader: z.boolean().optional(),
  textProvider: TextProviderConfigSchema.default({}),
  imageProvider: ImageProviderConfigSchema.default({}),
  saveApiKeys: z.boolean().default(false),
  theme: z.enum(['dark', 'light']).default('dark'),
  fontSize: z.number().int().min(12).max(32).default(16),
  autoSaveIntervalMs: z.number().int().positive().default(30000),
  /** Ren'Py 引擎设置：空字符串表示尚未配置，由主进程在开始任务时提示选择。 */
  renpy: z.object({
    sdkDirectory: z.string().max(4096).default(''),
    exportDirectory: z.string().max(4096).default('')
  }).default({})
});
export type AppSettings = z.infer<typeof AppSettingsSchema>;

// ---------- IPC Types ----------
export const IpcImportTextResultSchema = z.object({
  ok: z.boolean(),
  project: ProjectSchema.optional(),
  error: z.string().optional()
});


export const IpcConnectionTestResultSchema = z.object({
  ok: z.boolean(),
  latencyMs: z.number().optional(),
  error: z.string().optional()
});

export const ImageTargetSchema = z.object({
  type: z.enum(['character', 'scene']),
  id: z.string().min(1),
  expression: z.enum(CHARACTER_PORTRAIT_EXPRESSIONS).optional(),
  kind: AssetKindSchema.optional(),
  pose: PoseTypeSchema.optional(),
  reference: z.enum(['base', 'front', 'side', 'back', 'face']).optional()
});
export type ImageTarget = z.infer<typeof ImageTargetSchema>;

export const IpcImageGenRequestSchema = z.object({
  prompt: z.string(),
  characterId: z.string().optional(),
  sceneId: z.string().optional()
});

export const IpcImageGenResultSchema = z.object({
  ok: z.boolean(),
  dataUrl: z.string().optional(),
  error: z.string().optional()
});

// ---------- Export / Import helpers ----------
export function stripSecretsFromExport(project: Project): Project {
  return project;
}

export function validateProjectImport(data: unknown): Project {
  const result = ProjectSchema.safeParse(unpackBackgroundImages(data));
  if (!result.success) {
    throw new Error(`项目文件无效: ${result.error.message}`);
  }
  if (result.data.schemaVersion !== PROJECT_SCHEMA_VERSION) {
    throw new Error(`项目版本不匹配: 预期 v${PROJECT_SCHEMA_VERSION}, 实际 v${result.data.schemaVersion}`);
  }
  return result.data;
}
