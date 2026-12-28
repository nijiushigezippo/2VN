import type { CloudProtocol } from './cloud-images';
import type { LiveReaderApi } from './live-reader-api';
import type {
  AppSettings,
  Project,
  DialogueLine,
  ImageTarget,
  Scene,
  VisualAsset,
  VisualStyle,
  VisualDesign,
  VisualStyleProposal,
  CharacterDesignProposal
} from './schema';
import type { ExpressionType, PoseType } from './constants';
import type { ComfyWorkflow } from './comfy-workflow';
import type { OptimizePortraitResult, PortraitCutoutTarget } from './portrait-cutout';
import type { RenpyApi } from './renpy-api';

export type Result<T> = { ok: true; data: T } | { ok: false; error: string };

export interface ScenePromptRetryResult {
  scene: Scene;
  environmentReview?: string;
  sourceReviewed?: boolean;
  repairFailed?: boolean;
}

export interface CharacterPromptRetryResult {
  proposal: CharacterDesignProposal;
  appearanceBefore?: number;
  sourceReviewed: boolean;
}

export type ImageGenerationPhase = 'submitting' | 'queued' | 'running' | 'downloading' | 'matting';

export interface ImageProgressEvent {
  requestId: string;
  phase: ImageGenerationPhase;
}

export type ImageTargetKind =
  | 'base'
  | 'front'
  | 'side'
  | 'back'
  | 'face'
  | 'expression'
  | 'pose';

export type ImageTargetReference = 'base' | 'front' | 'side' | 'back' | 'face';

// Re-export the exact schema-derived target to keep renderer imports stable.
export type { ImageTarget };

export interface ImageGenerateResult {
  dataUrl: string;
  projectId: string;
  targetId: string;
  promptVersion: number;
  expression?: ExpressionType;
  requestId: string;
  /** 生成资产（仍为 unreviewed，必须由用户确认后才能使用）。 */
  asset: VisualAsset;
  /** 与生成时项目修订绑定的上下文令牌，过期结果会被拒绝。 */
  contextToken: string;
  kind: ImageTargetKind | string;
  pose?: PoseType;
  styleVersion: number;
  /** 场景生成时相同的上下文快照；角色生成也保留以便审阅。 */
  context: string;
  /** 本次背景来自同项目另一个已确认场景的复用；不会发起新的 HTTP 请求。 */
  reusedFromSceneId?: string | null;
  backgroundOutcome?: 'generated' | 'reused' | 'joined';
}

export interface GenerateImageOptions {
  requestId?: string;
  /** 用户显式重画/重新生成：跳过同环境复用。 */
  fresh?: boolean;
  /** One request only. Requires a separate main-process confirmation. */
  cgPhotoIds?: string[];
}

export interface BackgroundRequestMetrics {
  comfyRequests: number;
  generated: number;
  reused: number;
  sameScene: number;
  joined: number;
  forced: number;
  failed: number;
}

export interface ImageRequestDiagnostic {
  requestId: string;
  targetId: string;
  details: unknown;
}

export type ProposalResult = VisualStyleProposal;
export type DesignProposalResult = CharacterDesignProposal;

/**
 * 一次阅读准备（分析 + 全书风格 + 当前窗口角色设计）的结果快照。
 * contextToken 绑定发起请求时的项目上下文；readingProgress/updatedAt 不参与计算。
 */
export type ReadingPreparationResult = {
  projectId: string;
  contextToken: string;
  project: Project;
  startIdx: number;
  endIdx: number;
  wholeBook?: boolean;
  interrupted?: boolean;
};

export type ReadingPreparationStage = 'analysis' | import('./layered-protocol').PipelineStage;

export interface ReadingPreparationProgress {
  startedAt?: number;
  requests?: number;
  remainingMs?: number;
  requestId: string;
  stage: ReadingPreparationStage;
  completed: number;
  total: number;
  message: string;
  retry?: {
    attempt: number;
    limit: number;
    startIdx: number;
    endIdx: number;
    reason: string;
  };
}

export interface ImportedComfyWorkflow {
  workflow: ComfyWorkflow;
  fileName: string;
  nodeCount: number;
}

export type ConnectionKind = 'text' | 'image' | 'reference' | CloudProtocol;

export interface InkSceneAPI extends RenpyApi, LiveReaderApi {
  bootstrapWorldBible(project: Project): Promise<Result<import('./worldbible-schema').WorldBible>>;
  refineWorldBible(project: Project, request: { budget?: number; candidateId?: string; retry?: boolean }):
    Promise<Result<import('./worldbible-schema').WorldBible>>;
  listQualityReports(): Promise<Result<import('./quality-evaluation').QualityReportSummary[]>>;
  readQualityReport(id: string): Promise<Result<import('./quality-evaluation').QualityReport>>;
  importQualityReport(): Promise<Result<import('./quality-evaluation').QualityReport | null>>;
  evaluateQualitySnapshot(project: Project, observations?: import('./quality-evaluation').QualityObservations,
    openedAt?: number): Promise<Result<import('./quality-evaluation').QualityReport>>;
  saveQualityPortraitReview(id: string, sampleId: string, review: import('./quality-evaluation').PortraitReview): Promise<Result<import('./quality-evaluation').QualityReport>>;
  getBackgroundMetrics(projectId: string): Promise<Result<BackgroundRequestMetrics>>;
  getImageDiagnostics(projectId: string): Promise<Result<ImageRequestDiagnostic[]>>;
  getSettings(): Promise<Result<{ settings: AppSettings; credentialWarning?: string; keyStatus: { text: boolean; image: boolean; imagePlatforms?: string[] } }>>;
  saveSettings(settings: AppSettings, keys?: { text?: string; image?: string; clearText?: boolean; clearImage?: boolean }): Promise<Result<{ settings: AppSettings; keyStatus: { text: boolean; image: boolean; imagePlatforms?: string[] } }>>;
  testConnection(kind?: ConnectionKind): Promise<Result<{ latencyMs: number; networkOnly?: boolean }>>;
  pickNovel(encoding: 'auto' | 'utf-8' | 'gb18030' | 'utf-16le' | 'utf-16be'): Promise<Result<Project | null>>;
  rememberPosition(instance: string, position: Project['readingProgress'], summary: import('./bookshelf').BookSummary): Promise<Result<boolean>>;
  removeFromShelf(id: string, trashKey?: string): Promise<Result<boolean>>;
  lastReaderKey(): Promise<Result<string | null>>;
  stageOpen(recentId?: string): Promise<Result<{ project: Project; filePath: string; token: string } | null>>;
  resolveOpen(token: string, accept: boolean): Promise<Result<boolean>>;
  openProject(): Promise<Result<{ project: Project; filePath: string } | null>>;
  checkpointChanges(input: import('./checkpoint').CheckpointTransfer): Promise<Result<import('./checkpoint').CheckpointReceipt | null>>;
  mergeCharacters(project: Project, choice: import('./character-identity').MergeChoice): Promise<Result<Project>>;
  retainMedia(urls: string[]): Promise<Result<null>>;
  checkpointWork(project: Project): Promise<Result<boolean>>;
  listWork(): Promise<Result<{ key: string; name: string; updatedAt: string }[]>>;
  forgetWork(key: string): Promise<Result<boolean>>;
  recoverWork(key: string): Promise<Result<Project>>;
  readPoster?(id:string): Promise<Result<Uint8Array|null>>;
  readShelfPreview?(id:string, pin:string):Promise<Result<import('./shelf-preview').StoredPreview|null>>;
  libraryTitleBar?(dark:boolean):Promise<Result<null>>;
  listRecentProjects(): Promise<Result<import('./bookshelf').RecentProject[]>>;
  seriesDesk(input:import('./series-library').SeriesRequest): Promise<Result<import('./series-library').SeriesResponse>>;
  onSeriesProgress(listener:(message:string)=>void):()=>void;
  seriesSource(id:string): Promise<Result<import('./schema').Series>>;
  openRecentProject(id: string): Promise<Result<{ project: Project; filePath: string }>>;
  saveProject(project: Project, saveAs?: boolean): Promise<Result<{ filePath: string; instanceId?: string } | null>>;
  retryDialogue(project: Project, paragraphId: string): Promise<Result<DialogueLine>>;
  /** 显式重试单个背景场景的环境提示词；即使它不是当前阅读窗口的必需背景。 */
  retrySceneEnvironment(project: Project, sceneId: string): Promise<Result<Scene>>;
  proposeCloseups(project: Project, density: import('./closeup-plan').Density):
    Promise<Result<{scenes: Project['scenes'];failed:number;batches:number}>>;
  retryScenePrompt(project: Project, sceneId: string, automatic?: boolean | 'gallery' | 'batch'): Promise<Result<ScenePromptRetryResult>>;
  /** 全书风格建议：返回草稿，永不自动审批。 */
  proposeVisualStyle(project: Project): Promise<Result<VisualStyleProposal>>;
  /** 角色详细视觉设计建议：只使用已分析事实/已分析范围，永不自动审批。 */
  proposeCharacterDesign(project: Project, characterId: string): Promise<Result<CharacterDesignProposal>>;
  reviewSceneSettings(project: Project, ids?:string[]): Promise<Result<import('./scene-audit').SceneReviewResult>>;
  reviewRepairPrompt(project: Project, id: string): Promise<Result<boolean>>;
  retryCharacterPrompt(project: Project, characterId: string, requireReview?: boolean): Promise<Result<CharacterPromptRetryResult>>;
  /** 分层准备当前阅读窗口，返回原文锚定的待确认快照。 */
  prepareReading(project: Project, startIdx: number, endIdx: number, requestId?: string, wholeBook?: boolean,
    forceReanalysis?: boolean, mode?: 'next' | 'full' | 'scenes' | 'prompts'): Promise<Result<ReadingPreparationResult>>;
  onReadingPreparationProgress(listener: (event: ReadingPreparationProgress) => void): () => void;
  generateImage(project: Project, target: ImageTarget, requestIdOrOptions?: string | GenerateImageOptions): Promise<Result<ImageGenerateResult>>;
  /** 仅使用本地抠像为已有且当前可读/已确认的立绘添加透明显示副本，不调用图片或文本 API。 */
  optimizePortrait(project: Project, target: PortraitCutoutTarget): Promise<Result<OptimizePortraitResult>>;
  cancelPortraitOptimization(): Promise<Result<null>>;
  importComfyWorkflow(): Promise<Result<ImportedComfyWorkflow | null>>;
  pickImage(): Promise<Result<{ dataUrl: string } | null>>;
  cancelRequests(): Promise<Result<null>>;
  onImageProgress(listener: (event: ImageProgressEvent) => void): () => void;
}

declare global {
  interface Window {
    inkscene: InkSceneAPI;
  }
}

export {};
