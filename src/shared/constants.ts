export const APP_VERSION = '0.36.0';
export const APP_NAME = '2VN';
export const PROJECT_SCHEMA_VERSION = 1;
export const SETTINGS_SCHEMA_VERSION = 1;
export const TEXT_ANALYSIS_TIMEOUT_MS = 5 * 60 * 1000;
export const TEXT_CONNECTION_TEST_TIMEOUT_MS = 15 * 1000;
export const TEXT_ANALYSIS_MAX_OUTPUT_TOKENS = 16384;
export const ANALYSIS_PIPELINE_STAGES = ['style', 'facts', 'locations', 'identity', 'coverage', 'staging', 'dialogue', 'environment', 'design', 'director'] as const;
export const READING_PREPARATION_BATCH_LIMITS = { paragraphs: 12, chars: 3200 } as const;

export const ANALYSIS_CHUNK_PARAGRAPH_LIMIT = 200;
export const ANALYSIS_MAX_PARAGRAPH_LENGTH = 5000;
export const ANALYSIS_MAX_TEXT_LENGTH = 24000;
export const NOVEL_MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024;
export const NOVEL_MAX_PARAGRAPHS = 100000;
export const IMAGE_MAX_FILE_SIZE_BYTES = 32 * 1024 * 1024;
/**
 * 项目文件同时保存原始白底图和透明显示副本，因此项目级上限高于单图上限。
 * 单张原图/副本仍各受 32MB 限制。
 */
export const PROJECT_MAX_FILE_SIZE_BYTES = 256 * 1024 * 1024;
/** 单文件 bundle 外置原始资产，只受总磁盘而非 JSON 上限约束。 */
export const PROJECT_BUNDLE_MAX_FILE_SIZE_BYTES = 4 * 1024 * 1024 * 1024;

export const CHARACTER_PORTRAIT_EXPRESSIONS = [
  'neutral',
  'happy',
  'sad',
  'angry',
  'surprised',
  'thinking'
] as const;

export type ExpressionType = typeof CHARACTER_PORTRAIT_EXPRESSIONS[number];

export const POSE_TYPES = ['standing', 'sitting', 'turning'] as const;
export type PoseType = typeof POSE_TYPES[number];

export const REFERENCE_SLOTS = ['front', 'side', 'back', 'face'] as const;
export type ReferenceSlot = typeof REFERENCE_SLOTS[number];

export const ASSET_KINDS = [
  'base',
  'front',
  'side',
  'back',
  'face',
  'expression',
  'pose'
] as const;
export type AssetKind = typeof ASSET_KINDS[number];

/** 全书风格抽样边界：覆盖率优先，同时限制单次模型输入。 */
export const STYLE_SAMPLE_MAX_PARAGRAPHS = 48;
export const STYLE_SAMPLE_MAX_CHARS = 14000;
export const DESIGN_SAMPLE_MAX_PARAGRAPHS = 24;
export const DESIGN_SAMPLE_MAX_CHARS = 8000;
