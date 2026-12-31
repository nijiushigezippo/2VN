import { continuousFullArt, needsReadingLookahead, READING_QUEUE_DEFAULT_PARAGRAPHS, type ArtZone, type ScheduledArt } from '@shared/reading-flow';
import type { ImageTarget, Project } from '@shared/schema';

export type WorkZone = ArtZone | 'manual' | 'portrait' | 'environment' | 'illustration';
export interface AssetFailure {
  key: string;
  label: string;
  error: string;
  scenePromptId?: string;
}

export interface AssetPipelineState {
  running: boolean;
  currentLabel: string;
  currentId?: string;
  zone?: WorkZone;
  phase: string;
  succeeded: number;
  failures: AssetFailure[];
}

type Choice = { target: ImageTarget; zone: WorkZone; redraw?: [string, ImageTarget] };

// Recomputed after each provider request. An empty choice hands the slot to text if due.
export function nextReadingImage(project: Project, queue: ScheduledArt[], textDue: boolean,
  attemptedImage: boolean, redraw: [string, ImageTarget] | undefined,
  eligible: (target: ImageTarget) => boolean, promoted: (target: ImageTarget) => boolean): Choice | undefined {
  const plan = project.readingPlan;
  if (queue.some(item=>item.waitFor?.length)) {
    const pending=new Map(queue.map(item=>[item.target.id,item.target]));
    queue=queue.filter(item=>!item.waitFor?.some(id=>{
      const dependency=pending.get(id);
      return dependency && eligible(dependency);
    }));
  }
  const index = project.readingProgress.paragraphIdx;
  const continuous = continuousFullArt(project);
  if (continuous && textDue && index >= plan.endIdx) return;
  if (project.readingMode && index >= plan.startIdx && index < plan.endIdx) {
    const visible = queue.find(item => item.zone === 'current' && eligible(item.target));
    if (visible) return visible;
  }
  if (continuous) {
    // Alternate one image and one analysis batch while there is more text.
    // A jump into unanalyzed text takes precedence over distant pre-rendering.
    if (textDue && attemptedImage) return;
    const nearby = queue.find(item => item.zone === 'nearby' && eligible(item.target));
    if (nearby) return nearby;
  }
  if (redraw) return { target: redraw[1], zone: 'manual', redraw };
  const selected = queue.find(item => promoted(item.target) && eligible(item.target));
  if (selected) return selected;
  if (textDue && (!project.storyState?.bookPreparation?.pace || (attemptedImage && needsReadingLookahead(project)))) return;
  return queue.find(item => eligible(item.target));
}

export function readingTaskStatus(project: Project, state: {
  approved: boolean; paused: boolean; preparing: boolean; analysisError: boolean; generating: boolean;
  zone?: WorkZone; failed: number; queued: number; imageConfigured: boolean; textConfigured: boolean;
}) {
  const plan = project.readingPlan;
  const full = continuousFullArt(project);
  const remaining = plan.endIdx < project.novel.paragraphs.length;
  if (project.readingMode === 'text') return '仅阅读原文';
  if (state.preparing) return state.approved ? '正在分析后文' : '正在分析正文';
  if (!state.approved) return state.analysisError ? '分析未完成，请重试'
    : plan.status === 'empty' ? '尚未准备' : '等待确认阅读计划';
  if (state.paused) return state.generating ? '当前请求结束后暂停' : '自动生成已暂停';
  if (state.generating) {
    switch (state.zone) {
      case 'environment': return '正在自动修复背景提示词';
      case 'illustration': return '正在自动修复特写与插画提示词';
      case 'portrait': return '正在自动修复立绘提示词';
      case 'current': return '正在生成当前画面';
      case 'nearby': return '正在准备即将读到的画面';
      case 'ahead': return '正在提前生成后文画面';
      case 'backlog': return '正在补齐前文画面';
      case 'manual': return '正在重画指定素材';
      default: return '正在准备画面';
    }
  }
  if (state.failed) return '有生成任务失败，等待重试';
  if (!state.textConfigured && (project.characters.some(c => c.visualDesign.pendingPortraitReview && !c.visualDesign.portraitRepair) ||
      project.scenes.some(s => !s.promptRepairFailed && plan.deferredSceneIds?.includes(s.id))))
    return '提示词修复等待配置文本服务';
  if (state.analysisError) return '后文分析未完成，请重试';
  if (state.queued < 0) return '画面队列检查失败';
  if (state.queued > 0) return state.imageConfigured ? '等待生成画面' : '等待配置图片服务';
  if (remaining && project.readingMode === 'continuous') {
    if (!plan.autoContinue) return '已确认范围的画面已就绪，后文分析已关闭';
    return state.textConfigured ? '等待后续文本分析' : '等待配置文本服务';
  }
  if (project.readingMode !== 'production' && !full &&
      project.readingProgress.paragraphIdx + READING_QUEUE_DEFAULT_PARAGRAPHS < plan.endIdx)
    return '当前预读范围已完成，等待翻页';
  if (remaining || plan.startIdx > 0) return '已确认范围的画面已就绪';
  if (project.scenes.some(s => s.promptRepairFailed && plan.deferredSceneIds?.includes(s.id)))
    return '部分画面未通过复核，可批量重试';
  if (project.characters.some(c => c.visualDesign.pendingPortraitReview)) return '合格画面已完成，立绘修复稿待确认';
  return plan.deferredSceneIds?.length ? '合格画面已完成，仍有跳过项' : '全书合格画面已准备完成';
}
