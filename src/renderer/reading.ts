import { isCloud } from '@shared/cloud-images';
import type { AppSettings, Character, Project, Scene, VisualAsset, VisualAssetMeta } from '@shared/schema';
import type { ImageTarget } from '@shared/bridge';
import { isLoopback } from '@shared/url-utils';

/**
 * 渲染进程对阅读计划的只读访问器。
 *
 * Project.readingPlan 由后端共享 schema 提供；这里保留一个结构访问器，
 * 使前端在旧项目/旧快照上也能安全读取，而不会把缺失字段当成“已批准”。
 */
export type ReadingPlanStatus = 'empty' | 'draft' | 'approved';

export interface ReadingPlan {
  status: ReadingPlanStatus;
  startIdx: number;
  endIdx: number;
  styleVersion: number;
  designVersions: Record<string, number>;
  sceneVersions: Record<string, number>;
  deferredSceneIds?: string[];
  autoContinue: boolean;
  paused: boolean;
  approvedAt: string | null;
}

export const EMPTY_READING_PLAN: ReadingPlan = {
  status: 'empty',
  startIdx: 0,
  endIdx: 0,
  styleVersion: 0,
  designVersions: {},
  sceneVersions: {},
  autoContinue: true,
  paused: false,
  approvedAt: null
};

export function isDemoProject(project: Project | null): boolean {
  return !!project?.id.startsWith('demo-');
}

function nonNegativeInt(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : fallback;
}

function versionMap(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object') return {};
  const result: Record<string, number> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) result[key] = Math.floor(raw);
  }
  return result;
}

export function readReadingPlan(project: Project): ReadingPlan {
  const raw = (project as Project & { readingPlan?: Partial<ReadingPlan> }).readingPlan;
  if (!raw || typeof raw !== 'object') return { ...EMPTY_READING_PLAN, designVersions: {}, sceneVersions: {} };
  const status: ReadingPlanStatus = raw.status === 'draft' || raw.status === 'approved' ? raw.status : 'empty';
  return {
    status,
    startIdx: nonNegativeInt(raw.startIdx),
    endIdx: nonNegativeInt(raw.endIdx),
    styleVersion: nonNegativeInt(raw.styleVersion),
    designVersions: versionMap(raw.designVersions),
    sceneVersions: versionMap(raw.sceneVersions),
    ...(Array.isArray(raw.deferredSceneIds) ? { deferredSceneIds: raw.deferredSceneIds } : {}),
    autoContinue: raw.autoContinue !== false,
    paused: raw.paused === true,
    approvedAt: typeof raw.approvedAt === 'string' ? raw.approvedAt : null
  };
}

export function isPlanPrepared(plan: ReadingPlan): boolean {
  return plan.startIdx < plan.endIdx;
}

export function formatPreparedRange(plan: ReadingPlan, totalParagraphs: number): string {
  if (!isPlanPrepared(plan)) return '尚未准备阅读窗口';
  const start = Math.min(plan.startIdx + 1, Math.max(1, totalParagraphs));
  const end = Math.min(plan.endIdx, totalParagraphs);
  return `第 ${start}–${end} 段 / 共 ${totalParagraphs} 段`;
}

export function formatPlanScope(plan: ReadingPlan, totalParagraphs: number): string {
  if (!isPlanPrepared(plan)) return '未覆盖任何段落';
  const prepared = Math.max(0, Math.min(plan.endIdx, totalParagraphs) - Math.min(plan.startIdx, totalParagraphs));
  const remaining = Math.max(0, totalParagraphs - Math.min(plan.endIdx, totalParagraphs));
  return `已准备 ${prepared} 段，后文 ${remaining} 段尚未分析或生成`;
}

export function textServiceConfigured(
  settings: AppSettings | null,
  keyStatus: { text: boolean; image: boolean },
  isBrowser: boolean
): boolean {
  if (isBrowser || !settings) return false;
  const provider = settings.textProvider;
  if (!provider.model.trim()) return false;
  return keyStatus.text || isLoopback(provider.baseUrl);
}

export function imageServiceConfigured(
  settings: AppSettings | null,
  keyStatus: { text: boolean; image: boolean },
  isBrowser: boolean
): boolean {
  if (isBrowser || !settings) return false;
  const provider = settings.imageProvider;
  if (!provider.enabled) return false;
  if (provider.protocol === 'comfyui') {
    return !!provider.comfyui.baseUrl.trim();
  }
  return keyStatus.image || (provider.protocol === 'openai-images' && isLoopback(provider.baseUrl));
}

export type AssetApprovalOrigin = NonNullable<VisualAssetMeta['approvalMode']> | 'repair' | 'legacy';

export function usesCloudGeneration(target: ImageTarget, settings: AppSettings | null): boolean {
  return !!settings && isCloud(settings.imageProvider.protocol) &&
    (target.type === 'scene' || (target.kind ?? (target.expression ? 'expression' : 'base')) === 'base');
}

export function imageTargetServiceConfigured(
  target: ImageTarget,
  settings: AppSettings | null,
  keyStatus: { text: boolean; image: boolean },
  isBrowser: boolean
): boolean {
  if (isBrowser || !settings?.imageProvider.enabled) return false;
  const kind = target.kind ?? (target.expression ? 'expression' : 'base');
  if (kind === 'expression') return false;
  if (target.type === 'character' && kind !== 'base') {
    const config = settings.imageProvider.comfyuiReference;
    return !!config.baseUrl.trim() && config.imageBindings.length === 1;
  }
  return imageServiceConfigured(settings, keyStatus, isBrowser);
}

export function assetApprovalOrigin(asset: VisualAsset | null | undefined): AssetApprovalOrigin {
  if (!asset) return 'legacy';
  if (!asset.meta) return 'legacy';
  return asset.meta.approvalMode ?? (asset.meta.approvedByRepair ? 'repair' : 'manual');
}

export function assetOriginLabel(asset: VisualAsset | null | undefined): string {
  const origin = assetApprovalOrigin(asset);
  if (origin === 'reading-plan') return '自动采用 · 阅读计划授权';
  if (origin === 'repair') return '自动采用 · 一键修复授权';
  if (origin === 'manual') return '已人工确认';
  return '旧版示意图（无审核记录）';
}

export function targetLabel(project: Project, target: ImageTarget): string {
  if (target.type === 'scene') {
    const scene = project.scenes.find(item => item.id === target.id);
    return scene?.summary?.trim() ? `场景：${scene.summary}` : `场景 ${target.id}`;
  }
  const character = project.characters.find(item => item.id === target.id);
  const name = character?.name || target.id;
  if (target.kind === 'base' || (!target.kind && !target.expression)) return `${name} · 基准立绘`;
  if (target.kind === 'expression') {
    return `${name} · ${target.expression || '表情'}表情`;
  }
  if (target.kind === 'pose') return `${name} · ${target.pose || ''}姿态`;
  if (target.kind) return `${name} · ${target.kind}参考图`;
  return name;
}

export function prepStageLabel(stage: string | undefined): string {
  if (stage === 'analysis') return '分析阅读窗口';
  if (stage === 'environment') return '补全纯环境数据';
  if (stage === 'style') return '归纳全书风格';
  if (stage === 'design') return '补齐角色设计';
  if (stage === 'facts') return '提取原文事实';
  if (stage === 'locations') return '补提原文地点';
  if (stage === 'staging') return '编排场景与核对转场';
  if (stage === 'coverage') return '核对人物与地点覆盖';
  if (stage === 'identity') return '关联人物身份';
  if (stage === 'dialogue') return '定位对白与情绪';
  if (stage === 'director') return '规划镜头';
  return '准备阅读窗口';
}

/** 只把明确的临时故障视为“可再试一次”，配置/审核错误不会反复请求。 */
export function isTransientGenerationError(message: string): boolean {
  return /timeout|timed out|ETIMEDOUT|ECONN|network|fetch failed|socket|429|5\d\d|超时|连接中断|网络|暂时/i.test(message);
}

export function relevantCharacters(project: Project, plan: ReadingPlan): Character[] {
  const start = plan.startIdx;
  const end = plan.endIdx;
  if (end <= start) return [];
  const referenced = new Set<string>();
  for (const scene of project.scenes) {
    if (scene.paragraphStartIdx < end && start < scene.paragraphEndIdx) {
      for (const id of scene.presentCharacters) referenced.add(id);
    }
  }
  for (const line of project.dialogueLines) {
    if (!line.speakerId) continue;
    const index = project.novel.paragraphs.findIndex(paragraph => paragraph.id === line.paragraphId);
    if (index >= start && index < end) referenced.add(line.speakerId);
  }
  return project.characters.filter(character => referenced.has(character.id));
}

export function relevantScenes(project: Project, plan: ReadingPlan): Scene[] {
  const start = plan.startIdx;
  const end = plan.endIdx;
  if (end <= start) return project.scenes.slice(0, 4);
  return project.scenes.filter(scene => scene.paragraphStartIdx < end && start < scene.paragraphEndIdx);
}

export function sceneRangeLabel(scene: Scene): string {
  return `原文段落 ${scene.paragraphStartIdx + 1}–${scene.paragraphEndIdx}`;
}

export function appearanceEvidenceCount(character: Character): number {
  return character.appearanceFacts.length;
}

export function prepProgressText(event: { completed: number; total: number; message: string } | null): string {
  if (!event) return '';
  const base = event.message || '';
  const count = event.total > 0 ? ` (${Math.min(event.completed, event.total)}/${event.total})` : '';
  return `${base}${count}`;
}
