import type {
  ImageGenerateResult,
  InkSceneAPI,
  ReadingPreparationProgress,
  ReadingPreparationResult,
  Result
} from '@shared/bridge';
import type { Character, ImageTarget, Project } from '@shared/schema';
import {
  acceptReadingAsset,
  applyReadingPreparation,
  approveReadingPlan,
  getPreparationContext,
  getReadingAssetQueue,
  getReadingTaskKey,
  getReadingWindow,
  hasApprovedReadingPlan,
  selectReadingCharacters,
  setReadingPaused
} from '@shared/reading-flow';

export {
  acceptReadingAsset,
  applyReadingPreparation,
  approveReadingPlan,
  getPreparationContext,
  getReadingAssetQueue,
  getReadingTaskKey,
  getReadingWindow,
  hasApprovedReadingPlan,
  selectReadingCharacters,
  setReadingPaused
};

export type { ReadingPreparationResult };
export type ReadingPreparationProgressEvent = ReadingPreparationProgress;

export interface ReadingPreparationApi {
  prepareReading(
    project: Project,
    startIdx: number,
    endIdx: number,
    requestId?: string,
    wholeBook?: boolean,
    forceReanalysis?: boolean,
    mode?: 'next' | 'full'
  ): Promise<Result<ReadingPreparationResult>>;
  onReadingPreparationProgress(
    listener: (event: ReadingPreparationProgressEvent) => void
  ): () => void;
}

export type ReadingIpc = InkSceneAPI & Partial<ReadingPreparationApi>;

/** 访问后端新增的 prepareReading IPC；后端尚未落地时安全返回 null。 */
export function readingIpc(): ReadingIpc | null {
  if (typeof window === 'undefined') return null;
  const api = window.inkscene as ReadingIpc | undefined;
  return api ?? null;
}

export function hasPrepareReading(api: ReadingIpc | null): api is ReadingIpc & ReadingPreparationApi {
  return !!api && typeof api.prepareReading === 'function';
}

export function prepareReadingAvailable(): boolean {
  return hasPrepareReading(readingIpc());
}

export function canSubscribePreparationProgress(api: ReadingIpc | null): boolean {
  return !!api && typeof api.onReadingPreparationProgress === 'function';
}

/** 安全调用后端 helper：旧项目/旧快照上失败时返回 fallback。 */
export function safeHasApprovedReadingPlan(project: Project | null): boolean {
  if (!project) return false;
  try {
    return hasApprovedReadingPlan(project);
  } catch {
    return false;
  }
}

export function safeSelectReadingCharacters(project: Project, start: number, end: number): Character[] {
  try {
    return selectReadingCharacters(project, start, end);
  } catch {
    return [];
  }
}

export function safeReadingAssetQueue(project: Project): ImageTarget[] {
  return getReadingAssetQueue(project);
}

export function safeTaskKey(project: Project, target: ImageTarget): string {
  try {
    return getReadingTaskKey(project, target);
  } catch {
    return `${target.type}:${target.id}:${target.kind || ''}:${target.expression || ''}:${target.pose || ''}`;
  }
}

export function acceptReadingAssetForPlan(
  project: Project,
  target: ImageTarget,
  result: ImageGenerateResult
): Project {
  // 后端契约的结构类型使用附加索引签名以保持运行时校验自由度；
  // bridge 的 ImageGenerateResult 共享类型没有该索引签名，二者结构一致。
  return acceptReadingAsset(project, target, result as unknown as Parameters<typeof acceptReadingAsset>[2]);
}
