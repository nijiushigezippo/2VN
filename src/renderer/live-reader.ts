import type { InkSceneAPI } from '@shared/bridge';
import type {
  LiveProgress,
  LiveReaderApi,
  LiveReaderCommand,
  LiveReaderEvent,
  LiveReaderStatus
} from '@shared/live-reader-api';
import type { AppSettings, Project, VisualAsset } from '@shared/schema';
import { readReadingPlan, type ReadingPlan } from './reading';

export type ReadingEngine = 'live' | 'classic';

export const READER_ENGINE_LABELS: Record<ReadingEngine, string> = {
  live: "Ren'Py 实时阅读器（默认）",
  classic: '2VN 经典阅读器（备用）'
};

/** 主进程契约尚未把 LiveReaderApi 并入 InkSceneAPI 时的本地适配类型。 */
export type LiveReaderBridge = InkSceneAPI & Partial<LiveReaderApi>;

export interface LiveSession {
  embedded?: boolean;
  mounted?: boolean;
  sessionId: string;
  projectId: string;
}

export type LiveEventDecision = 'ignore' | 'adopt-started' | 'accept';

/** 读取默认引擎；旧设置/内存草稿缺少字段时同样按实时阅读（live）处理。 */
export function readerEngineOf(settings: AppSettings | null | undefined): ReadingEngine {
  return settings?.readingEngine === 'classic' ? 'classic' : 'live';
}

export function resolveReaderEntry(engine: ReadingEngine, liveAvailable: boolean): 'live' | 'classic' {
  return engine === 'live' && liveAvailable ? 'live' : 'classic';
}

export function liveReaderBridge(): LiveReaderBridge | null {
  if (typeof window === 'undefined') return null;
  const api = (window as Window & { inkscene?: InkSceneAPI }).inkscene as LiveReaderBridge | undefined;
  return api ?? null;
}

export function liveReaderAvailable(): boolean {
  const api = liveReaderBridge();
  return !!api && typeof api.liveReaderStart === 'function';
}

export function hasLiveReaderStart(api: LiveReaderBridge | null): api is LiveReaderBridge & Pick<LiveReaderApi, 'liveReaderStart'> {
  return !!api && typeof api.liveReaderStart === 'function';
}

export function hasLiveReaderUpdate(api: LiveReaderBridge | null): api is LiveReaderBridge & Pick<LiveReaderApi, 'liveReaderUpdate'> {
  return !!api && typeof api.liveReaderUpdate === 'function';
}

export function hasLiveReaderStop(api: LiveReaderBridge | null): api is LiveReaderBridge & Pick<LiveReaderApi, 'liveReaderStop'> {
  return !!api && typeof api.liveReaderStop === 'function';
}

export function hasLiveReaderRecovery(api: LiveReaderBridge | null): api is LiveReaderBridge & Pick<LiveReaderApi, 'liveReaderRecovery'> {
  return !!api && typeof api.liveReaderRecovery === 'function';
}

/**
 * 过滤跨会话、跨项目和重复事件。`started` 可能早于 start IPC 返回到达，
 * 因此在没有活动会话时只接受“待启动项目”的 started；其余晚到事件一律忽略。
 */
export function decideLiveEvent(args: {
  event: LiveReaderEvent;
  active: LiveSession | null;
  pendingProjectId: string | null;
  currentProjectId: string | null;
}): LiveEventDecision {
  const { event, active, pendingProjectId, currentProjectId } = args;
  if (event.kind === 'started') {
    if (active) {
      // 重复 started / 第二个窗口的 started 都不改变当前会话。
      return 'ignore';
    }
    if (pendingProjectId && event.projectId === pendingProjectId && currentProjectId === event.projectId) {
      return 'adopt-started';
    }
    return 'ignore';
  }
  if (!active) return 'ignore';
  if (event.sessionId !== active.sessionId || event.projectId !== active.projectId) return 'ignore';
  // 项目已切换时，不把旧会话的进度/命令写进新项目。
  if (currentProjectId !== active.projectId) return 'ignore';
  return 'accept';
}

/**
 * 原生 Ren'Py 上报的位置是权威来源，包括回滚和读档导致的倒退。
 * 段落 ID 与索引冲突时以稳定 ID 为准；无法定位则返回 null（忽略该事件）。
 */
export function liveProgressParagraphIndex(project: Project, progress: LiveProgress): number | null {
  if (!progress || typeof progress !== 'object') return null;
  const paragraphs = project.novel.paragraphs;
  const byId = typeof progress.paragraphId === 'string' && progress.paragraphId
    ? paragraphs.findIndex(paragraph => paragraph.id === progress.paragraphId)
    : -1;
  const index = typeof progress.paragraphIndex === 'number' ? progress.paragraphIndex : -1;
  const indexValid = Number.isInteger(index) && index >= 0 && index < paragraphs.length;

  if (indexValid) {
    const paragraph = paragraphs[index];
    if (paragraph && progress.paragraphId && paragraph.id !== progress.paragraphId) {
      return byId >= 0 ? byId : null;
    }
    return index;
  }
  return byId >= 0 ? byId : null;
}

export function livePlanStatus(plan: ReadingPlan): LiveReaderStatus['plan'] {
  if (plan.paused) return 'paused';
  return plan.status;
}

export interface LiveStatusInput {
  project: Project;
  plan: ReadingPlan;
  preparing: boolean;
  taskStatus?: string;
  preparationFailed?: boolean;
  currentLabel?: string;
  generating: boolean;
  succeeded: number;
  failed: number;
}

export function buildLiveReaderStatus(input: LiveStatusInput): LiveReaderStatus {
  const { project, plan, preparing, generating, succeeded, failed } = input;
  const task = input.taskStatus
    ? input.taskStatus + (generating && input.currentLabel ? ' · ' + input.currentLabel.slice(0, 60) : '')
    : preparing
    ? 'AI 正在准备阅读窗口'
    : generating
      ? `正在生成画面${input.currentLabel ? ' · ' + input.currentLabel.slice(0, 60) : ''} · 已采用 ${Math.max(0, succeeded)} 张`
      : failed > 0
        ? `有 ${failed} 项生成失败`
        : '空闲';
  return {
    plan: livePlanStatus(plan),
    task: !input.taskStatus && !preparing && input.preparationFailed ? `后文准备未完成，请在 2VN 重试${task === '空闲' ? '' : ' · ' + task}` : task,
    succeeded: Math.max(0, succeeded),
    failed: Math.max(0, failed),
    textAvailable: project.novel.paragraphs.length > 0 && !!project.novel.fullText,
    imagesAvailable: projectHasImages(project)
  };
}

function hasAsset(asset: VisualAsset | null | undefined): boolean {
  return !!asset && typeof asset.dataUrl === 'string' && asset.dataUrl.length > 0;
}

export function projectHasImages(project: Project): boolean {
  if (project.scenes.some(scene => hasAsset(scene.image))) return true;
  return project.characters.some(character =>
    hasAsset(character.readingRole?.photo) || hasAsset(character.basePortrait)
    || Object.values(character.expressionPortraits ?? {}).some(hasAsset)
    || Object.values(character.posePortraits ?? {}).some(hasAsset)
    || Object.values(character.referenceImages ?? {}).some(hasAsset)
  );
}

/** 轻量内容摘要；只在视觉/计划/原文对象本身变化时计算（调用方做引用缓存）。 */
function digest(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

function assetSignature(asset: VisualAsset | null | undefined): unknown {
  if (!hasAsset(asset) || !asset) return null;
  return {
    length: asset.dataUrl.length,
    digest: digest(asset.dataUrl),
    meta: asset.meta ?? null,
    camera: asset.camera ?? null,
    cutout: asset.cutout
      ? [
          asset.cutout.sourceFingerprint,
          asset.cutout.dataUrl.length,
          digest(asset.cutout.dataUrl),
          asset.cutout.geometry.canvasWidth,
          asset.cutout.geometry.canvasHeight
        ]
      : null
  };
}

function valuesSignature(record: object | undefined): unknown {
  return Object.entries(record ?? {}).map(([key, asset]) => [key, assetSignature(asset as VisualAsset | null | undefined)]);
}

/** 只推进阅读位置时，避免逐张重新计算图片摘要。 */
export function createLiveSignatureCache() {
  let cached: { key: unknown[]; value: string } | undefined;
  return (project: Project) => {
    const key = [
      project.id, project.name, project.readingMode, project.continuousArt, project.novel, project.readingPlan, project.visualStyle,
      project.characters, project.scenes, project.dialogueLines, project.analysisHistory,
      project.sceneDirection, project.visualShots, project.sceneAssetIssues, project.worldBible
    ];
    if (cached && cached.key.every((part, index) => part === key[index])) return cached.value;
    cached = { key, value: liveProjectSignature(project) };
    return cached.value;
  };
}

/**
 * 只包含会影响 Ren'Py 画面/原文定位的内容。
 * 有意排除 readingProgress、updatedAt：仅仅阅读推进不应
 * 触发整份项目重新发送。调用方可以按对象引用缓存，避免每段重算。
 */
export function liveProjectSignature(project: Project): string {
  const plan = readReadingPlan(project);
  const novel = project.novel;
  return JSON.stringify({
    id: project.id,
    name: project.name,
    readingMode: project.readingMode,
    continuousArt: project.continuousArt,
    worldRevision: project.worldBible?.enabled ? project.worldBible.revision : undefined,
    novel: {
      title: novel.title,
      encoding: novel.encoding,
      fullTextLength: novel.fullText.length,
      fullTextDigest: digest(novel.fullText),
      chapters: novel.chapters.map(chapter => [
        chapter.id,
        chapter.title,
        chapter.paragraphStartIdx,
        chapter.paragraphEndIdx
      ]),
      paragraphs: novel.paragraphs.map(paragraph => [
        paragraph.id,
        paragraph.start,
        paragraph.end,
        paragraph.text.length,
        digest(paragraph.text)
      ])
    },
    plan: [
      plan.status,
      plan.startIdx,
      plan.endIdx,
      plan.styleVersion,
      plan.designVersions,
      plan.sceneVersions,
      project.readingPlan?.closeupVersions,
      plan.deferredSceneIds,
      project.readingPlan?.sceneKeys,
      plan.autoContinue,
      plan.paused,
      plan.approvedAt
    ],
    style: project.visualStyle,
    continuity: project.analysisHistory.filter(entry => entry.success),
    sceneDirection: project.sceneDirection,
    visualShots: project.visualShots ?? [],
    sceneAssetIssues: project.sceneAssetIssues ?? null,
    dialogue: project.dialogueLines,
    characters: project.characters.map(character => ({
      id: character.id,
      name: character.name,
      aliases: character.aliases,
      appearanceFacts: character.appearanceFacts,
      baseAppearanceBefore: character.baseAppearanceBefore,
      readingPose: character.readingPose,
      promptStatus: character.promptStatus,
      promptVersion: character.promptVersion,
      design: character.visualDesign,
      role:character.readingRole && [character.readingRole.name,character.readingRole.speech,character.readingRole.narration,
        assetSignature(character.readingRole.photo ?? null)],
      base: assetSignature(character.basePortrait),
      expressions: valuesSignature(character.expressionPortraits),
      poses: valuesSignature(character.posePortraits),
      references: valuesSignature(character.referenceImages),
      archive: character.assetArchive.map(({ asset, ...entry }) => [entry, assetSignature(asset)])
    })),
    scenes: project.scenes.map(({ image, imageArchive, ...scene }) => ({
      ...scene,
      image: assetSignature(image),
      imageArchive: imageArchive.map(assetSignature)
    }))
  });
}

/**
 * 恢复快照只有在项目 ID 一致且用户明确选择时才可载入。
 * 绝不自动覆盖已保存项目，也不会把恢复快照写回磁盘。
 */
export function chooseRecoveryCandidate(
  savedProject: Project,
  candidate: Project | null | undefined,
  accepted: boolean
): Project | null {
  if (!accepted || !candidate) return null;
  return candidate.id === savedProject.id && candidate.instanceId === savedProject.instanceId &&
    candidate.novel.fullText === savedProject.novel.fullText ? candidate : null;
}

/** Ren'Py 命令到阅读计划动作的映射；`return`/`refresh` 不改变计划状态。 */
export function liveCommandPlanAction(command: LiveReaderCommand): 'pause' | 'continue' | null {
  if (command === 'pause') return 'pause';
  if (command === 'continue') return 'continue';
  return null;
}

export type { LiveReaderCommand, LiveReaderEvent, LiveReaderStatus };
