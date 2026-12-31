import { CloseupPlanner, type ProposeBeats } from '../components/CloseupPlanner';
import { GalleryRepair } from '../components/GalleryRepair';
import { RepairCenter } from '../components/RepairCenter';
import { sceneRepairs } from '@shared/scene-repair';
import { portraitRepairs } from '@shared/portrait-queue';
import { FileUp, TextQuote, BookOpen, ArrowRight, FolderOpen, SlidersHorizontal } from 'lucide-react';
import { demoCover } from '../components/ShelfScenery';
import { modeNames, productionSummary } from '@shared/reading-mode';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { decodeText, detectEncoding } from '@shared/novel-parser';
import { NOVEL_MAX_FILE_SIZE_BYTES } from '@shared/constants';
import type { Character, Project, Scene, SceneNarrativeFrame, VisualDesign, VisualStyle } from '@shared/schema';
import { ENVIRONMENT_FIELD_LABELS, environmentCompletenessProblems, sceneEnvironmentOf } from '@shared/scene-environment';
import { characterPortraitDescription, styleCompletenessProblems } from '@shared/reading-quality';
import { spoilerEnabled } from '@shared/spoiler-protection';
import { AssetGallery } from './AssetsOverviewPage';
import type { AssetPipelineState } from '../reading-tasks';
import { continuousFullArt, getBookPreparationPending, hasReadingCharacterApproval, readingCharacterProblem, readingSceneAdmission,
  readingStyleProblem } from '@shared/reading-flow';
import { compileSceneTimeline, sceneNarrativeFrame } from '@shared/presentation-scene';
import { CharacterPromptRetryButton } from '../components/CharacterPromptRetryButton';
import { PreparationTiming } from '../components/PreparationTiming';
import { useProgressiveReading } from '@shared/reading-flow';
import { ArtCard, type ArtActions } from '../components/ArtCard';
import { ProjectTools } from '../components/ProjectTools';
import { CharacterMergeControl } from '../components/CharacterMergeControl';
import type { LocationRejection } from '@shared/layered-protocol';
import type { ReadingPreparationProgressEvent } from '../reading-flow-api';
import {
  formatPreparedRange,
  isPlanPrepared,
  isDemoProject,
  prepProgressText,
  prepStageLabel,
  relevantScenes,
  type ReadingPlan
} from '../reading';

const NARRATIVE_FRAME_LABELS: Record<SceneNarrativeFrame, string> = {
  current: '现实', reported: '转述', flashback: '回忆', dream: '梦境', mentioned: '提及'
};
const LOCATION_REJECTION_LABELS: Record<LocationRejection['code'], string> = {
  invalid_format: '返回字段格式无效',
  outside_range: '地点起止段落超出本次核对范围',
  quote_missing: '引文与该段原文不一致',
  quote_ambiguous: '相同引文在段内出现多次',
  quote_outside_batch: '引文超出本次提交的原文片段',
  invalid_quote_boundary: '引文切开了一个字符或缺少正文',
  location_not_in_quote: '引文未包含可用地点名',
  unknown_frame: '模型未确认叙事层',
  frame_mismatch: '叙事层与引文位置不一致',
  not_current_narration: '当前地点缺少旁白依据',
  quote_not_narration: '引文不在旁白中，无法自动确定地点叙事层'
};

function locationFrameLabel(frame: NonNullable<LocationRejection['proposedFrame']>): string {
  if (frame === 'source') return '按原文';
  if (frame === 'unknown') return '未知';
  return NARRATIVE_FRAME_LABELS[frame];
}

export interface PreparationUiState {
  running: boolean;
  requestId: string | null;
  error: string | null;
  startIdx: number;
  endIdx: number;
  automatic: boolean;
}

const STYLE_FIELDS: { key: keyof VisualStyle; label: string; rows: number }[] = [
  { key: 'genre', label: '题材与基调', rows: 2 },
  { key: 'era', label: '时代', rows: 2 },
  { key: 'region', label: '地域与环境', rows: 2 },
  { key: 'rendering', label: '呈现方式', rows: 2 },
  { key: 'palette', label: '配色', rows: 2 },
  { key: 'lighting', label: '光线', rows: 2 },
  { key: 'texture', label: '质感', rows: 2 },
  { key: 'negativePrompt', label: '应避免', rows: 2 },
  { key: 'notes', label: '风格备注（仅审核/记录，不参与生图）', rows: 2 }
];

function display(value: string | null | undefined): string {
  return value && value.trim() ? value : '—';
}

function CommitTextarea({
  value,
  onCommit,
  rows = 2,
  placeholder
}: {
  value: string;
  onCommit: (next: string) => void;
  rows?: number;
  placeholder?: string;
}) {
  const [draft, setDraft] = useState(value);
  const focusedRef = useRef(false);
  useEffect(() => {
    if (!focusedRef.current) setDraft(value);
  }, [value]);
  return (
    <textarea
      className="reading-edit-area"
      rows={rows}
      value={draft}
      placeholder={placeholder}
      onFocus={() => { focusedRef.current = true; }}
      onChange={event => setDraft(event.target.value)}
      onBlur={() => {
        focusedRef.current = false;
        if (draft !== value) onCommit(draft);
      }}
      onKeyDown={event => {
        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
          event.currentTarget.blur();
        }
      }}
    />
  );
}

function FieldRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="reading-field">
      <span className="reading-field-label">{label}</span>
      <span className="reading-field-value">{display(value)}</span>
    </div>
  );
}

function StyleReview({ project, onUpdate, onApprove, onPropose, focus, busy, canPropose }: {
  project: Project;
  onUpdate: (patch: Partial<VisualStyle>) => void;
  onApprove: () => void;
  onPropose: () => void;
  focus: boolean;
  busy: boolean;
  canPropose: boolean;
}) {
  const style = project.visualStyle;
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (focus && ref.current) {
      ref.current.open = true;
      ref.current.scrollIntoView({ block: 'start' });
    }
  }, [focus]);
  const problem = styleCompletenessProblems(style)[0];
  return <details className="reading-review-section style-review" ref={ref}>
    <summary><h2>全书风格</h2>
      <span>{[style.genre, style.rendering, style.palette].filter(Boolean).join(' · ') || '展开设置全书画面风格'}</span>
      <b className={'reading-badge ' + (style.status === 'approved' ? 'ok' : 'warn')}>
        {style.status === 'approved' ? '已批准' : '待确认'} · v{style.version}</b>
    </summary>
    <p className="muted">修改画风会使旧版图片过期，需重新确认。审核备注和来源说明不参与生图。</p>
    <fieldset disabled={busy} className="reading-edit-grid">
      {STYLE_FIELDS.map(field => <label key={field.key} className="reading-edit-item">
        <span>{field.label}</span>
        <CommitTextarea value={style[field.key] as string} rows={field.rows}
          onCommit={next => onUpdate({ [field.key]: next } as Partial<VisualStyle>)} />
      </label>)}
    </fieldset>
    <details className="reading-edit-details">
      <summary>原文依据与来源说明 · {style.evidenceParagraphIds.length} 段</summary>
      {style.evidenceParagraphIds.map(id => <blockquote className="evidence-quote" key={id}>
        {project.novel.paragraphs[Number(id.slice(2))]?.text.slice(0, 160)}</blockquote>)}
      <label className="reading-edit-item">来源说明
        <CommitTextarea rows={3} value={style.sourceDescription} onCommit={sourceDescription => onUpdate({ sourceDescription })}/>
      </label>
    </details>
    <div className="tool-buttons">
      <button className="btn btn-ghost" disabled={busy || !canPropose} onClick={onPropose}>AI 归纳全书风格</button>
      <button className="btn" disabled={busy || !!problem || style.status === 'approved'} onClick={onApprove}>批准当前风格</button>
      {problem && <span className="muted">{problem}</span>}
    </div>
  </details>;
}

import { ReadingRoleEditor } from '../components/ReadingRoleEditor';
import { SeriesLooks } from '../components/Series';

function CharacterCard({
  project,
  character,
  art,
  onRetry,
  retryDisabledReason,
  deferredReason,
  onApprove,
  approveDisabled,
  onUpdate
}: {
  project: Project;
  character: Character;
  art: ArtActions;
  onRetry: () => Promise<boolean>;
  retryDisabledReason?: string;
  deferredReason?: string;
  onApprove?: () => void;
  approveDisabled?: boolean;
  onUpdate: (patch: Partial<VisualDesign>) => void;
}) {
  const first = project.storyState?.identities.find(identity => identity.characterId === character.id && identity.presence === 'present');
  const design = character.visualDesign;
  const description = characterPortraitDescription(design);
  return (
    <ArtCard project={project} target={{ type: 'character', id: character.id, kind: 'base' }} actions={art}>
      {!art.editor?.concealImage && <><div className="reading-card-head">
        <div>
          <h3>{character.name}</h3>
          <div className="reading-character-meta">
            {!art.editor?.protected && character.aliases.length > 0 && <span>别名：{character.aliases.join('、')}</span>}
            {first && <span>登场依据 · 第 {Number(first.evidence.paragraphId.slice(2)) + 1} 段</span>}
            <span>原文外貌证据 {character.appearanceFacts.length} 条</span>
          </div>
        </div>
        <div className="reading-badges">

          {design.status === 'approved' && <span className="reading-badge ok">已批准</span>}
        </div>
      </div>
      <ReadingRoleEditor book={project} actor={character} edit={art.editActor} disabled={art.busy}/>
      {!art.editor?.protected && art.editActor && <SeriesLooks book={project} actor={character} edit={art.editActor} disabled={art.busy}/>}
      {!art.editor?.protected && !character.basePortrait && <FieldRow label="立绘描述" value={description || '待补齐立绘提示词'} />}
      </>}
      {design.pendingPortraitReview && <p className="reading-source-line" role="status">
        {design.portraitRepair === 'exhausted' ? '自动修复后仍未通过核对，保留简化稿供参考。'
          : '已保留简化稿。阅读计划运行时会自动生成并复核提示词，无需逐个重试。'}
      </p>}
      <CharacterPromptRetryButton onRetry={onRetry} disabledReason={retryDisabledReason} />
      {!art.editor?.concealImage && deferredReason && <p className="reading-source-line">{deferredReason} 此角色暂缓作画。</p>}
      {onApprove && <button type="button" className="btn btn-ghost" onClick={onApprove} disabled={approveDisabled}>
        {design.pendingPortraitReview ? '采用修复稿并加入作画' : '确认此角色并加入作画'}
      </button>}
      {!art.editor?.concealImage && character.appearanceFacts.length > 0 && (
        <details className="reading-edit-details">
          <summary>原文外貌事实（不是 AI 补全）</summary>
          <ul className="reading-fact-list">
            {character.appearanceFacts.map((fact, index) => (
              <li key={`${fact.description}-${index}`}>
                {fact.description}
                {fact.evidenceParagraphIds.length > 0 && (
                  <span className="muted"> · {fact.evidenceParagraphIds.join('、')}</span>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      {!art.editor?.protected && !character.artDraft && !character.basePortrait && <details className="reading-edit-details">
        <summary>微调角色设计（可选，修改后需要重新确认）</summary>
        <label className="reading-edit-item">
          <span>立绘描述</span>
          <CommitTextarea value={description} rows={4} onCommit={next => onUpdate({ portraitPrompt: next })} />
        </label>
      </details>}
    </ArtCard>
  );
}

function SceneCard({
  project,
  art,
  scene,
  onUpdatePrompt,
  narrativeFrame,
  requiredForPlan,
  repairing,
  issue,
  onRetryPrompt,
  retryDisabledReason,
  showCharacters
}: {
  project: Project;
  art: ArtActions;
  scene: Scene;
  onUpdatePrompt: (next: string) => void;
  narrativeFrame: SceneNarrativeFrame;
  requiredForPlan: boolean;
  repairing: boolean;
  issue?: string;
  onRetryPrompt: () => Promise<void>;
  retryDisabledReason?: string;
  showCharacters?: (ids: string[]) => string[];
}) {
  const environment = sceneEnvironmentOf(scene);
  const background = scene.type === 'background';
  const environmentProblems = background ? environmentCompletenessProblems(scene) : [];
  const needsPrompt = !!issue || environmentProblems.length > 0 || !scene.prompt.trim();
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState('');
  const [completedVersion, setCompletedVersion] = useState<number>();
  async function retry() {
    setRetryError('');
    setRetrying(true);
    try {
      await onRetryPrompt();
      setCompletedVersion(scene.promptVersion + 1);
    } catch (error) {
      setRetryError(error instanceof Error ? error.message : String(error));
    } finally {
      setRetrying(false);
    }
  }
  const nonCurrent = narrativeFrame !== 'current';
  const frameLabel = NARRATIVE_FRAME_LABELS[narrativeFrame];
  return (
    <ArtCard project={project} target={{ type: 'scene', id: scene.id }} actions={art}>
      {!art.editor?.concealImage && <><div className="reading-card-head">
        <div>
          <h3>{scene.summary || scene.location || scene.id}</h3>
          <div className="reading-character-meta">
            <span>原文段落 {scene.paragraphStartIdx + 1}–{scene.paragraphEndIdx}</span>
            {background && <span>背景只展示环境，人物通过立绘显示</span>}
          </div>
        </div>
        <div className="reading-badges">
          <span className="reading-badge proposal">{background ? '环境提案' : scene.closeup ? '剧情特写' : '剧情插画'}</span>
          {nonCurrent && <span className="reading-badge">{frameLabel}场景</span>}
          {repairing ? <span className="reading-badge">待自动修复</span>
            : issue ? <span className="reading-badge">暂缓作画</span>
            : scene.closeupBeat?.reviewed && scene.prompt.trim() && scene.promptStatus==='unreviewed' ? <span className="reading-badge ok">提示词就绪</span>
            : scene.closeup && scene.promptStatus !== 'approved' ? <span className="reading-badge warn">待确认</span>
            : scene.promptStatus === 'approved' && <span className="reading-badge ok">已批准</span>}
        </div>
      </div>
      {repairing ? <p className="reading-source-line">后台会自动补齐提示词，复核通过后按计划作画。</p>
        : issue && <p className="reading-notice">{scene.closeupBeat?.issue || issue}</p>}
      {background && !requiredForPlan && !nonCurrent && !scene.image && <p className="reading-source-line">
        当前阅读计划未采用这个候选地点，不会自动作画。
      </p>}
      {!repairing && environmentProblems.length > 0 ? (
        <p className="reading-source-line">
          环境数据尚未完整：{environmentProblems.slice(0, 3).join('；')}。
          {!requiredForPlan && nonCurrent
            ? `该场景属于${frameLabel}层，当前没有镜头引用，整篇准备不会为它生成现实背景提示词；可单独重试生成。`
            : '可单独重试此场景，不影响阅读原文。'}
        </p>
      ) : !repairing && background && (
        <>
          <details className="reading-edit-details"><summary>环境细节</summary><div className="reading-style-grid">
            {(['description', 'layout', 'camera', 'ambient', 'timeOfDay', 'lighting', 'weather'] as const).map(field => (
              <FieldRow key={field} label={ENVIRONMENT_FIELD_LABELS[field]} value={environment[field]} />
            ))}
          </div>
          {(environment.objects.length > 0 || environment.materials.length > 0) && (
            <FieldRow label="环境物件与材质" value={[...environment.objects, ...environment.materials].join('、')} />
          )}
          {environment.inferredAdditions.length > 0 && (
            <p className="reading-source-line">
              视觉补全（AI 为完成画面所作的保守推断，非原文事实）：{environment.inferredAdditions.join('、')}
            </p>
          )}
          </details>
        </>
      )}
      {!art.editor?.protected && !scene.image && <FieldRow label={background ? '背景提示词' : '插画提示词'} value={scene.prompt} />}
      </>}
      {(needsPrompt || retrying) && (
        <div className="reading-scene-retry">
          <button type="button" className="btn btn-ghost" disabled={retrying || !!retryDisabledReason} onClick={retry}>
            {retrying ? '正在生成提示词…' : background ? '重试生成此场景提示词' : '生成此插画提示词'}
          </button>
          {!retrying && retryDisabledReason && <p className="reading-source-line">{retryDisabledReason}</p>}
          {retryError && <p role="alert" className="reading-source-line">生成失败：{retryError}</p>}
        </div>
      )}
      {completedVersion === scene.promptVersion && <p role="status" className="reading-source-line">新提示词已写入此场景。</p>}
      {!art.editor?.concealImage && <details className="reading-edit-details">
        <summary>高级：叙事元数据（用于选角、证据与故事，不进入背景）</summary>
        <div className="reading-style-grid">
          <FieldRow label="叙事时间" value={scene.timeOfDay} />
          <FieldRow label="叙事地点" value={scene.location} />
          <FieldRow label="叙事光线" value={scene.lighting} />
          <FieldRow label="叙事构图" value={scene.composition} />
          <FieldRow label="叙事物件" value={scene.requiredObjects.join('、')} />
          {showCharacters && scene.presentCharacters.length > 0 && (
            <FieldRow label="在场角色" value={showCharacters(scene.presentCharacters).join('、')} />
          )}
        </div>
        {scene.evidenceRefs.length > 0 && (
          <div>
            <h4>原文证据段落（不是 AI 补全）</h4>
            <ul className="reading-fact-list">
              {scene.evidenceRefs.map((ref, index) => (
                <li key={`${ref.paragraphId}-${index}`}>
                  “{ref.quote}”<span className="muted"> · {ref.paragraphId}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {scene.inferredAdditions.length > 0 && (
          <p className="reading-source-line">
            叙事推测补充（非原文事实）：{scene.inferredAdditions.join('、')}
          </p>
        )}
      </details>}
      {!art.editor?.protected && !scene.artDraft && !scene.image && <details className="reading-edit-details">
        <summary>{background ? '微调背景提示词（只描述环境；修改后需要重新确认）' : '编辑插画提示词'}</summary>
        <CommitTextarea value={scene.prompt} rows={4} onCommit={onUpdatePrompt} />
      </details>}
    </ArtCard>
  );
}

export function ReadingSetupPage({
  art,
  project,
  plan,
  planApproved,
  isBrowser,
  busy,
  preparation,
  preparationProgress,
  textConfigured, imageConfigured, taskStatus, onChooseMode, onViewTasks,
  onPick,
  draft, onDraftChange,
  onImportText,
  onDemo,
  onStartPreparation,
  onPrepareNext,
  onFillPrompts,
  onReplanScenes,
  onReanalyzeBook,
  onCancelPreparation,
  onRetryPreparation,
  onRetryDialogue,
  onRetryCharacterPrompt,
  onMergeCharacters,
  onApproveReadingCharacter,
  onRetryPromptBatch, onProposeBeats, sceneReview, onStartRepair, repairProgress, repairSteps, onStopRepair, repairReport,
  onRetryScenePrompt,
  onRetryPipelineWindow,
  onConfirmPlan,
  onSetAutoContinue,
  liveSessionActive = false,
  onFocusLiveReader,
  onStopLiveReader,
  onOpenReader,
  onOpenSettings,
  onOpenWorld, assets, onReadAt, onPrioritize, onPause, onRetryFailed, editingOnly, focusStyle, onAnalyze, processingImages, onProposeStyle, onApproveStyle,
  onUpdateStyle,
  onUpdateDesign,
  onUpdateScenePrompt,
  selectedCharacters
}: {
  project: Project | null;
  plan: ReadingPlan;
  planApproved: boolean;
  isBrowser: boolean;
  busy: boolean;
  preparation: PreparationUiState;
  preparationProgress: ReadingPreparationProgressEvent | null;
  textConfigured: boolean;
  imageConfigured: boolean;
  taskStatus?: string;
  onChooseMode: () => void;
  onPick: (encoding: 'auto' | 'utf-8' | 'gb18030' | 'utf-16le' | 'utf-16be') => void;
  draft: {title:string; text:string};
  onDraftChange: (changes:{title?:string; text?:string})=>void;
  onImportText: (text: string, title: string, encoding?: 'utf-8' | 'utf-8-bom' | 'gb18030' | 'utf-16le' | 'utf-16be') => void;
  onDemo: () => void;
  onStartPreparation: () => void;
  onPrepareNext?: () => void;
  onFillPrompts?: () => void;
  onReplanScenes?: () => void;
  onReanalyzeBook: () => void;
  onCancelPreparation: () => void;
  onRetryPreparation: () => void;
  onRetryDialogue: (paragraphId: string) => void;
  onRetryCharacterPrompt: (characterId: string) => Promise<boolean>;
  art: ArtActions;
  onMergeCharacters: (choice: import('@shared/character-identity').MergeChoice) => Promise<boolean>;
  onApproveReadingCharacter: (characterId: string) => void;
  onRetryPromptBatch: () => void;
  onProposeBeats: ProposeBeats;
  sceneReview: import('../components/GalleryRepair').ReviewActions;
  onStartRepair: (source: Project, plan: import('@shared/repair-plan').RepairPlan) => void;
  onStopRepair: () => void;
  repairProgress?: string;
  repairSteps?: import('../components/RepairCenter').RepairSteps;
  repairReport?: string;
  onRetryScenePrompt: (sceneId: string) => Promise<void>;
  onRetryPipelineWindow?: (start: number, end: number) => void;
  onConfirmPlan: (autoContinue: boolean) => void;
  onSetAutoContinue: (autoContinue: boolean) => void;
  liveSessionActive?: boolean;
  onFocusLiveReader?: () => void;
  onStopLiveReader?: () => void;
  onOpenReader: () => void;
  onOpenSettings: () => void;
  onOpenWorld: () => void;
  assets: AssetPipelineState;
  onReadAt: (index: number) => void;
  onPrioritize: (ids: string[]) => void;
  onPause: (value: boolean) => void;
  editingOnly: boolean;
  onViewTasks: () => void;
  onRetryFailed: () => void;
  onAnalyze: (start: number, end: number) => void;
  processingImages: boolean;
  focusStyle: boolean;
  onProposeStyle: () => void;
  onApproveStyle: () => void;
  onUpdateStyle: (patch: Partial<VisualStyle>) => void;
  onUpdateDesign: (id: string, patch: Partial<VisualDesign>) => void;
  onUpdateScenePrompt: (id: string, prompt: string) => void;
  selectedCharacters: Character[];
}) {
  const [options, setOptions] = useState(focusStyle);
  const [confirmDirection,setConfirmDirection]=useState<string>();
  const [diagnostics, setDiagnostics] = useState(false);
  useEffect(() => { if (focusStyle) setOptions(true); }, [focusStyle]);
  const [dragOver, setDragOver] = useState(false);
  const {text:pasteText, title:pasteTitle} = draft;
  const [autoContinueDraft, setAutoContinueDraft] = useState(plan.autoContinue);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => setAutoContinueDraft(plan.autoContinue), [plan.autoContinue, project?.id]);

  const isDemo = isDemoProject(project);
  const dialogueDiagnostics = useMemo(() => !diagnostics ? [] : project?.dialogueLines.filter(line =>
    line.presentationDiagnostic || line.presentationIssue === 'invalid_segments') ?? [], [project?.dialogueLines, diagnostics]);
  const prepared = isPlanPrepared(plan);
  const scenes = useMemo(() => (project ? relevantScenes(project, plan) : []), [project, plan.startIdx, plan.endIdx]);
  // 全书素材都可编辑，确认范围仍取当前窗口。
  const sceneList = project?.scenes ?? [];
  const admission = useMemo(() => {
    if (!project || plan.startIdx < 0 || plan.endIdx <= plan.startIdx ||
        plan.endIdx > project.novel.paragraphs.length) return { backgrounds: [], issues: new Map<string, string>() };
    return readingSceneAdmission(project, plan.startIdx, plan.endIdx);
  }, [project, plan.startIdx, plan.endIdx]);
  const missingCast=useMemo(()=>{
    if(!project || !prepared) return 0;
    const checked=project.storyState?.bookPreparation?.visualReviews;
    const reviews=checked && new Map(Object.entries(checked));
    return selectedCharacters.filter(c=>!c.basePortrait && !!readingCharacterProblem(project,c,plan.startIdx,plan.endIdx,reviews)).length;
  },[project,prepared,selectedCharacters,plan.startIdx,plan.endIdx]);
  const requiredSceneIds = useMemo(() => new Set(admission.backgrounds.map(scene => scene.id)), [admission]);
  const visibleBackgroundGaps = useMemo(() => {
    if (!project || !prepared) return [];
    const paragraphs = project.novel.paragraphs;
    const usable = new Set(admission.backgrounds.filter(s=>!admission.issues.has(s.id)).map(s=>s.id));
    const intervals = compileSceneTimeline(project).spans.filter(s=>s.from<plan.endIdx && s.to>plan.startIdx &&
      (s.kind==='blank' || (s.sceneId && usable.has(s.sceneId))));
    const gaps: { start: number; end: number }[] = [];
    let coveredUntil = plan.startIdx;
    function recordGap(start: number, end: number) {
      if (start < end && paragraphs.slice(start, end).some(paragraph => paragraph.text.trim())) {
        gaps.push({ start, end });
      }
    }
    for (const span of intervals) {
      recordGap(coveredUntil, span.from);
      coveredUntil = Math.max(coveredUntil, span.to);
    }
    recordGap(coveredUntil, plan.endIdx);
    return gaps;
  }, [project, prepared, plan.startIdx, plan.endIdx, admission]);
  const reports = project?.storyState?.windows.find(window => window.start === plan.startIdx && window.end === plan.endIdx)?.reports;
  const factsReport = reports?.find(report => report.stage === 'facts');
  const locationReport = reports?.find(report => report.stage === 'locations');
  const identityProblem = reports?.find(report => report.stage === 'identity' && report.status === 'failed')?.reason;
  const environmentProblem = reports?.find(report => report.stage === 'environment' &&
    (report.status === 'failed' || report.status === 'degraded'))?.reason;
  const factProblem = factsReport?.status === 'failed' ? `原文事实阶段未通过。${factsReport.reason ?? ''}` : undefined;
  const locationProblem = locationReport?.status === 'failed'
    ? `地点补提失败。${locationReport.reason ?? ''}` : locationReport?.reason;
  const emptyScenesMessage = [factProblem, locationProblem ?? (!factProblem ? factsReport?.reason : undefined)]
    .filter(Boolean).join(' ') || '当前窗口暂无场景提案，阅读时显示原文。';
  const characterRetryGate = isBrowser ? '请在桌面应用中生成提示词。'
    : !textConfigured ? '请先在设置中配置文本模型和连接。'
    : preparation.running ? '阅读准备完成后可重试。'
    : busy ? '正在处理其他任务，请稍候。'
    : project && (project.visualStyle.status === 'rejected' || styleCompletenessProblems(project.visualStyle).length)
      ? '请先补齐全书视觉风格。' : undefined;
  const requiredCharacterIds = new Set(selectedCharacters.map(character => character.id));
  const renderCharacter = (character: Character, art: ArtActions) => {
    if (!project) return null;
    const required = requiredCharacterIds.has(character.id);
    const problem = required ? readingCharacterProblem(project, character, plan.startIdx, plan.endIdx) : undefined;
    const repairing = assets.running && assets.zone === 'portrait' && assets.currentId === character.id;
    const canApprove = planApproved && required && !problem && !hasReadingCharacterApproval(project, character);
    return (
      <CharacterCard art={art} key={`${project.id}:${character.id}`} project={project} character={character}
        onUpdate={patch => onUpdateDesign(character.id, patch)}
        onRetry={() => onRetryCharacterPrompt(character.id)} retryDisabledReason={repairing ? '正在自动修复立绘提示词。' : characterRetryGate}
        deferredReason={problem?.reason} onApprove={canApprove ? () => onApproveReadingCharacter(character.id) : undefined}
        approveDisabled={busy || preparation.running || repairing} />
    );
  };

  const handleDrop = async (event: React.DragEvent) => {
    event.preventDefault();
    setDragOver(false);
    const file = event.dataTransfer.files[0];
    if (!file || busy) return;
    if (!/\.txt$/i.test(file.name) || file.size > NOVEL_MAX_FILE_SIZE_BYTES) {
      alert('请选择 10MB 以内的 TXT 文件');
      return;
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const encoding = detectEncoding(bytes);
      onImportText(decodeText(bytes, encoding), file.name.replace(/\.txt$/i, ''), encoding);
    } catch (error) {
      alert(error instanceof Error ? error.message : '无法读取 TXT 文件。');
    }
  };

  const handleFilePick = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file || busy) return;
    if (file.size > NOVEL_MAX_FILE_SIZE_BYTES) {
      alert('请选择 10MB 以内的 TXT 文件');
      event.target.value = '';
      return;
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const encoding = detectEncoding(bytes);
      onImportText(decodeText(bytes, encoding), file.name.replace(/\.txt$/i, ''), encoding);
    } catch (error) {
      alert(error instanceof Error ? error.message : '无法读取 TXT 文件。');
    }
    event.target.value = '';
  };

  const summary = useMemo(() => project ? productionSummary(project,art?.cgEnabled) : null, [project,art?.cgEnabled]);
  if (!project) {
    return (
      <div className="page reading-setup-page import-page">
        <div className="page-header">
          <div className="glass-kicker" aria-hidden="true">Import</div>
          <h1>导入小说</h1>
          <p className="page-desc">
            先在本地识别章节和段落。选择阅读模式并确认后才会调用模型。
          </p>
        </div>

        <div className="import-cards">
          <div
            className={`import-card drop-card ${dragOver ? 'drag-over' : ''}`}
            onDragOver={event => { event.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={handleDrop}
          >
            <div className="drop-target">
            <div className="card-icon"><FileUp/></div>
            <h3>{dragOver?'松开以导入':'拖拽 TXT 文件到这里'}</h3>
            <p>导入后可预览字数和章节数量</p>
            <input ref={fileInputRef} type="file" accept=".txt" style={{ display: 'none' }} onChange={handleFilePick} />
            <button className="btn btn-accent" onClick={() => fileInputRef.current?.click()} disabled={busy}><FolderOpen size={17}/>选择文件</button>
            </div>
            <div className="encoding-row">
              <span>按编码打开</span>
              <button className="btn btn-ghost" onClick={() => onPick('auto')} disabled={busy || isBrowser}>自动编码</button>
              <button className="btn btn-ghost" onClick={() => onPick('gb18030')} disabled={busy || isBrowser}>GB18030</button>
              <button className="btn btn-ghost" onClick={() => onPick('utf-16le')} disabled={busy || isBrowser}>UTF-16 LE</button>
              <button className="btn btn-ghost" onClick={() => onPick('utf-16be')} disabled={busy || isBrowser}>UTF-16 BE</button>
            </div>
          </div>

          <div className="import-card paste-card">
            <h3><TextQuote size={20}/>粘贴文本</h3>
            <input
              className="title-input"
              aria-label="小说标题"
              placeholder="小说标题"
              value={pasteTitle}
              onChange={event => onDraftChange({title:event.target.value})}
            />
            <textarea
              className="paste-area"
              aria-label="小说正文"
              placeholder="在此粘贴小说正文..."
              value={pasteText}
              onChange={event => onDraftChange({text:event.target.value})}
            />
            <div className="paste-actions">
            <span>{pasteText.length.toLocaleString('zh-CN')} 字符</span>
            <button
              className="btn btn-accent"
              onClick={() => onImportText(pasteText, pasteTitle || '未命名小说')}
              disabled={!pasteText.trim() || busy}
            >
              下一步 · 选择模式<ArrowRight size={16}/>
            </button>
            </div>
          </div>

          <div className="import-card demo-card">
            <img src={demoCover} alt="" draggable={false}/>
            <div><h3>雨巷初遇</h3><p>内置演示作品，无需配置模型即可体验。</p></div>
            <button className="btn btn-ghost" onClick={onDemo} disabled={busy}><BookOpen size={16}/>打开演示项目</button>
          </div>
        </div>

        {isBrowser && (
          <div className="reading-notice">
            浏览器预览模式只能打开演示项目或粘贴文本阅读；AI 准备和自动生图请在桌面应用中使用。
          </div>
        )}
      </div>
    );
  }

  const bookPreparation = project?.storyState?.bookPreparation;
  const coversImportedText = plan.startIdx === 0 && plan.endIdx === project.novel.paragraphs.length;
  const progressive = useProgressiveReading(project);
  const allPending = bookPreparation ? getBookPreparationPending(project) : [];
  const bookPending = coversImportedText ? allPending : progressive ? allPending.filter(row => row.start < plan.endIdx) : [];
  const waitingScenes = planApproved ? sceneRepairs(project) : [];
  const failedScenes = planApproved ? sceneRepairs(project, true) : [];
  const fixed = planApproved && !!project.readingPlan?.deferredSceneIds?.some(id =>
    !admission.issues.has(id) && scenes.some(scene => scene.id === id) &&
    !waitingScenes.some(s => s.id === id) && !failedScenes.some(s => s.id === id));
  const styleIssue = readingStyleProblem(project);
  const mode = project.readingMode ?? 'instant';
  const production = mode === 'production';
  const fullImages = continuousFullArt(project);
  const textOnly = mode === 'text';
  const verified = bookPreparation?.verified ?? [];
  const paragraphs = project.novel.paragraphs;
  const analyzed = bookPreparation ? verified.reduce((sum, row) => sum + row.end - row.start, 0)
    : Math.max(0, plan.endIdx - plan.startIdx);
  const missingBackgrounds=admission.backgrounds.filter(s=>admission.issues.has(s.id)).length;
  const missingCloseups=admission.issues.size-missingBackgrounds;
  const needsPrompts=admission.issues.size+missingCast;
  const canFillPrompts=onFillPrompts && coversImportedText && plan.status==='draft' &&
    !!bookPreparation?.sourceChecks && !bookPending.length && !styleIssue && !isBrowser && needsPrompts>0;
  const canConfirm = (!production || (!!summary && (!summary.total || imageConfigured))) && prepared && (!planApproved || fixed) && !preparation.running && !busy &&
    bookPending.length === 0 && !styleIssue;
  const retry = preparation.running ? preparationProgress?.retry : undefined;
  const effectiveAutoContinue = planApproved ? plan.autoContinue : autoContinueDraft;
  const needsReconfirm = plan.status === 'approved' && !planApproved;
  const pendingPortraits = planApproved ? portraitRepairs(project).length
    : selectedCharacters.filter(c => c.visualDesign.pendingPortraitReview && !c.visualDesign.portraitRepair).length;
  const exhausted = planApproved ? portraitRepairs(project, true).length + failedScenes.length : 0;
  const waiting = pendingPortraits + waitingScenes.length;
  const repairing = new Set(waitingScenes.map(scene => scene.id));
  const manualIssues = [...admission.issues.keys()].filter(id => !repairing.has(id) && !failedScenes.some(s => s.id === id)).length;
  const total = project.characters.length + sceneList.length;
  const protect=spoilerEnabled(project);
  const showPreparation = (production && !coversImportedText) || (!prepared && !total) || preparation.running || !!preparation.error || !!bookPending.length;
  const done = project.characters.filter(c => c.basePortrait).length + sceneList.filter(s => s.image).length;
  const paused = plan.paused || editingOnly;
  return (
    <div className="page reading-setup-page">
      <div className="glass-kicker" aria-hidden="true">Studio</div>
      <div className="editor-header">
        <h1 title={project.name}>{project.name}</h1>
        <button className="btn btn-ghost" onClick={onChooseMode} disabled={busy || !!repairProgress} title="切换阅读模式">{modeNames[mode]} ▾</button>
        {!textOnly && !isBrowser && <RepairCenter references={art?.cgEnabled} steps={repairSteps} report={repairReport} book={project}
          text={textConfigured} images={imageConfigured} onStart={onStartRepair} onStop={onStopRepair}
          progress={repairProgress} disabled={busy || preparation.running || assets.running}/>}
        <button className="btn btn-ghost" aria-expanded={options} onClick={() => {
          if(options || !protect || window.confirm('作品设置包含全书风格与分析明细，可能涉及未读内容。继续查看吗？')) setOptions(!options);
        }}><SlidersHorizontal size={15}/>作品设置</button>
        <button className="btn btn-accent" onClick={liveSessionActive ? onFocusLiveReader : onOpenReader} data-testid="reading-open-engine">
          <BookOpen size={16}/>
          {liveSessionActive ? "回到 Ren'Py" : isBrowser ? '预览原文' : !planApproved ? '阅读原文' : project.readingProgress.paragraphIdx ? '继续阅读' : '开始阅读'}
        </button>
      </div>
      {textOnly ? <div className="editor-progress">已保留完整原文，未启动 AI。
        <button className="link-button" onClick={onChooseMode}>选择阅读模式</button></div> : <>
      <div className="editor-progress">
        <span>正文分析</span><progress aria-label="正文分析" max={paragraphs.length} value={analyzed}/>
        <span>{analyzed} / {paragraphs.length} 段</span>
        <span>{production ? (planApproved ? '全书制作' : '全文核对后批量生图') : mode === 'continuous'
          ? fullImages ? '全书作画 · 当前画面优先' : '随阅读进度作画' : '按阅读进度准备后文'}</span>
        {mode === 'continuous' && <button className="link-button" disabled={busy || !!repairProgress} onClick={onChooseMode}>调整作画范围</button>}
      </div>
      <div className="editor-progress">
        <span data-testid="reading-task-status">{planApproved && taskStatus
          ? taskStatus + (assets.running && assets.currentLabel ? ' · ' + assets.currentLabel : '')
          : preparation.running ? '分析中' : prepared ? '待确认' : '待准备'}</span>
        {!!total && <><progress value={done} max={total} aria-label="已有图片"/>
          <span>已有图片 {done} / {total}（已识别）</span></>}
        {!planApproved && prepared && bookPreparation && !showPreparation && !options &&
          <span>原文已核对 {bookPreparation.totalWindows - allPending.length}/{bookPreparation.totalWindows} 个窗口</span>}
        {!prepared && !showPreparation && !options &&
          <button className="link-button" onClick={() => setOptions(true)}>准备阅读计划</button>}
        <div className="editor-spacer"/>
        {planApproved && <button className="link-button" disabled={busy || !!repairProgress} onClick={() => onPause(!paused)}>
          {paused ? '继续自动生成' : '暂停自动生成'}</button>}
        <button className="link-button" onClick={onViewTasks}>查看任务</button>
      </div>
      {!repairProgress && !repairReport && !!project.repairJob?.extraBackgrounds?.length &&
        <p className="reading-source-line">有 {project.repairJob.extraBackgrounds.length} 处新背景待确认。打开「一键修复」查看。</p>}
      {!repairProgress && !repairReport && !!project.repairJob?.remaining.length &&
        <p className="reading-source-line">上次修复还有 {project.repairJob.remaining.length} 项未完成。打开「一键修复」查看详情并续修。</p>}
      {(repairProgress || repairReport) && <p role="status" className="reading-source-line" data-testid="repair-result">
        {repairProgress || repairReport}</p>}
      {waiting > 0 && <p className="reading-source-line" data-testid="portrait-repairs">
        {pendingPortraits > 0 && pendingPortraits + ' 个角色'}{pendingPortraits && waitingScenes.length ? '、' : ''}
        {waitingScenes.length > 0 && waitingScenes.length + ' 张场景或插画'}待修复。
        {!planApproved ? '确认计划后自动处理。' : paused ? '继续自动生成后将自动处理。'
          : !textConfigured ? '配置文本服务后将自动处理。'
          : assets.failures.some(item => /^(repair:|prompt-service)/.test(item.key)) ? '请检查文本服务后点击「重试失败项」。'
          : '复核通过后按当前计划自动作画。'}可能产生文本和图片服务费用。
      </p>}
      {exhausted > 0 && <p className="reading-source-line" data-testid="portrait-exhausted">
        {exhausted} 项提示词自动修复后仍未通过核对，暂缓作画。
        <button className="btn btn-ghost btn-mini" disabled={busy || paused || preparation.running || !textConfigured}
          onClick={onRetryPromptBatch}>批量重试提示词 · {exhausted}</button>
      </p>}
      {planApproved && production && summary && <p className="reading-source-line">
        {summary.total ? '待生成 ' + summary.total + ' 张' + (!imageConfigured ? ' · 请先配置图片服务' : '')
          : assets.failures.length ? '仍有生成失败项' : '当前合格画面已准备完成'}
      </p>}
      {assets.failures.length > 0 && <div className="reading-notice" role="alert">
        {assets.failures.length} 项生成失败 · {assets.failures[0].label} · {assets.failures[0].error}
        <button className="btn btn-ghost btn-mini" disabled={busy || !planApproved || plan.paused}
          onClick={onRetryFailed}>重试失败项</button>
      </div>}
      {options && <section className="editor-options">
        <button className="btn btn-ghost" disabled={busy} onClick={onChooseMode}>切换阅读模式</button>
      <StyleReview project={project} onUpdate={onUpdateStyle} onPropose={onProposeStyle} onApprove={onApproveStyle}
        focus={focusStyle} busy={busy || preparation.running} canPropose={!isBrowser && textConfigured} />
      <ProjectTools key={project.id} project={project} onAnalyze={onAnalyze} onOpenWorld={onOpenWorld}
        processingImages={processingImages}
        disabled={busy || preparation.running || !textConfigured || isBrowser} />
      {planApproved && !production && (
        <div className="reading-auto-continue reading-auto-continue-inline">
          <label>
            <input
              type="checkbox"
              checked={plan.autoContinue}
              onChange={event => onSetAutoContinue(event.target.checked)}
            />
            {mode === 'continuous' ? '后台持续分析全文' : '自动续备下一阅读窗口'}
          </label>
          <span className="muted">关闭后停止分析后文，已确认的内容仍按所选范围作画。</span>
        </div>
      )}

        <button className="btn btn-ghost" onClick={() => setDiagnostics(!diagnostics)} aria-expanded={diagnostics}>开发者工具 · 分析诊断</button>
        {diagnostics && <>
          {!dialogueDiagnostics.length && !project.storyState && <p>暂无诊断记录</p>}
      {dialogueDiagnostics.length > 0 && <details className="reading-prep-panel reading-dialogue-diagnostics">
        <summary>对白标注诊断（{dialogueDiagnostics.length} 段）</summary>
        <ul>
          {dialogueDiagnostics.map(line => {
            const diagnostic = line.presentationDiagnostic;
            const label = diagnostic?.status === 'repaired' ? '已补齐' : diagnostic?.status === 'needs_review' ? '待审核' : '已降级';
            return <li key={line.paragraphId} className="reader-status-line">
              <span>{line.paragraphId} · {label} · {diagnostic?.reason ?? '沿用原文旁白'}</span>{' '}
              <button className="btn btn-ghost btn-mini" disabled={busy || preparation.running || isBrowser || !textConfigured}
                onClick={() => onRetryDialogue(line.paragraphId)}>重新分析本段</button>
            </li>;
          })}
        </ul>
      </details>}

      {project?.storyState && <details className="info-block">
        <summary>分层分析诊断</summary>
        {bookPending.length > 0 && <ul>{bookPending.map(window => <li key={window.start}>
          第 {window.start + 1} 至 {window.end} 段 · {window.reason}{' '}
          <button className="btn btn-ghost btn-mini" disabled={busy || preparation.running || isBrowser || !textConfigured}
            onClick={() => onRetryPipelineWindow?.(window.start, window.end)}>重试此窗口</button>
        </li>)}</ul>}
        <p>{project.storyState.facts.length} 条原文事实，{project.storyState.identities.length} 条身份记录，
          {project.visualShots?.length ?? 0} 个镜头，{project.storyState.conflicts.length} 条待核实修正。</p>
        {[...project.storyState.windows].sort((a, b) => a.start - b.start || a.end - b.end).map(window => <details key={`${window.start}:${window.end}`}>
          <summary>第 {window.start + 1} 至 {window.end} 段</summary>
          <ul>{window.reports.map((report, index) => <li key={`${report.stage}:${index}`}>
            {prepStageLabel(report.stage)} · {report.status} · {report.requests} 次请求 · {report.elapsedMs} ms ·
            {report.estimated ? '估算 ' : '实计 '}{report.inputTokens}/{report.outputTokens} Token
            {report.cached ? ' · 缓存命中' : ''}{report.reason ? ` · ${report.reason}` : ''}
            {!!report.locationRejections?.length && <ul>{report.locationRejections.map((item, n) => <li key={n}>
              {[item.paragraphId, item.through ? `至 ${item.through}` : '', item.location,
                item.quote ? `“${item.quote}”` : '', LOCATION_REJECTION_LABELS[item.code],
                item.proposedFrame && item.sourceFrame
                  ? `模型填 ${locationFrameLabel(item.proposedFrame)}，原文判定 ${locationFrameLabel(item.sourceFrame)}` : ''
              ].filter(Boolean).join(' · ')}
            </li>)}</ul>}
            {!!report.sceneProblems?.length && <ul>{report.sceneProblems.map(item => <li key={item.sceneId}>
              {item.sceneId} · {item.reason}
            </li>)}</ul>}
          </li>)}</ul>
          {window.reports.some(report => report.status === 'failed' || report.status === 'degraded') &&
            <button className="btn btn-ghost" disabled={busy || preparation.running || isBrowser || !textConfigured}
              onClick={() => onRetryPipelineWindow?.(window.start, window.end)}>重新分析此窗口</button>}
        </details>)}
        <details><summary>近期原文证据与镜头</summary>
          <ul>
            {project.storyState.facts.slice(-12).map(fact => <li key={fact.id}>
              {fact.evidence.paragraphId} · {fact.frames.join(' → ')} · {fact.certainty} · {fact.evidence.quote}
            </li>)}
            {project.storyState.identities.slice(-12).map((identity, index) => <li key={`${identity.characterId}:${index}`}>
              {identity.characterId} · {identity.presence} · {identity.evidence.paragraphId} · {identity.evidence.quote}
            </li>)}
            {project.visualShots?.slice(-12).map(shot => <li key={shot.id}>
              {shot.kind} · {shot.narrativeLayer} · {shot.start.paragraphId}–{shot.end.paragraphId}
            </li>)}
          </ul>
        </details>
      </details>}

        </>}
      </section>}
      {(showPreparation || options) && !textConfigured && !isBrowser && !planApproved && !isDemo && <div className="reading-setup-warning">
        文本模型尚未配置，仍可阅读原文。
        <button className="btn btn-ghost" onClick={onOpenSettings}>前往设置</button>
      </div>}
      {isBrowser && <p className="muted">浏览器支持查看素材和预览原文片段，进入故事请使用桌面版。</p>}
      {liveSessionActive && <div className="reading-notice" data-testid="live-reader-active-notice">
        Ren'Py 实时阅读进行中。
        {onStopLiveReader && <button className="link-button" onClick={onStopLiveReader}>结束实时阅读</button>}
      </div>}
      {(showPreparation || options) && (
      <section className="reading-prep-panel">
        <div className="reading-prep-copy">
          <h2>{prepared ? '阅读计划' : '准备阅读'}</h2>
          {!prepared && !preparation.running && <p className="muted">先分析角色与场景，确认计划后再生成图片。也可以直接阅读原文。</p>}
          {preparation.running && (
            <div className="reading-prep-progress" role="status">
              <div className="reading-prep-stage">
                {retry
                  ? `正在自动重试第 ${retry.startIdx + 1}–${retry.endIdx} 段（${retry.attempt}/${retry.limit}）`
                  : prepStageLabel(preparationProgress?.stage)}
              </div>
              <div className={`reading-progress-bar${preparationProgress?.total ? '' : ' indeterminate'}`}>
                <span
                  style={{
                    width: preparationProgress && preparationProgress.total > 0
                      ? `${Math.min(100, preparationProgress.completed / preparationProgress.total * 100)}%`
                      : '30%'
                  }}
                />
              </div>
              <div className="reading-prep-message">
                {retry && !protect && <div>未通过原因：{retry.reason}</div>}
                {protect ? '正在准备…' : prepProgressText(preparationProgress) || '正在准备…'}
                <PreparationTiming progress={preparationProgress} />
              </div>
            </div>
          )}
          {preparation.error && !preparation.running && (
            <div className="reading-prep-error">
              <span>⚠ {protect ? '正文准备未完成，可重试或在作品设置中查看分析明细。' : preparation.error}</span>
              <button
                className="btn btn-ghost btn-mini"
                onClick={onRetryPreparation}
                disabled={busy || isBrowser}
              >
                重试准备
              </button>
            </div>
          )}
          {!preparation.running && bookPreparation && (
            <p className="muted">
              原文已核对 {bookPreparation.totalWindows - allPending.length}/{bookPreparation.totalWindows} 个窗口。
              {bookPending.length > 0 && `仍有 ${bookPending.length} 个窗口待补齐。`}
              {progressive && !bookPending.length && !coversImportedText && '当前范围可阅读。'}
              {preparationProgress?.requests != null && ` 本次发出 ${preparationProgress.requests} 次请求。`}
              {!!preparationProgress?.remainingMs && allPending.length > 0 &&
                ` 按已完成窗口估算，全文剩余分析约 ${Math.ceil(preparationProgress.remainingMs / 60000)} 分钟，不含暂停与作画。`}
            </p>
          )}
        </div>
        <div className="reading-prep-actions">
          {!production && progressive && onPrepareNext && !preparation.running && !coversImportedText &&
            <button className="btn" onClick={onPrepareNext} disabled={busy || isBrowser || !textConfigured}>
              {!prepared ? '优先准备开头' : bookPending.length ? '重试当前窗口' : '准备下一窗口'}
            </button>}
          {preparation.running ? (
            <button className="btn btn-danger" onClick={onCancelPreparation} disabled={busy}>{production ? "暂停分析" : "取消准备"}</button>
          ) : (
            <button
              className="btn"
              onClick={onStartPreparation}
              disabled={busy || isBrowser || !textConfigured || (planApproved && coversImportedText)}
              title={!textConfigured
                  ? '请先在设置中配置文本模型'
                  : undefined}
            >
              {planApproved && coversImportedText ? '整篇计划已确认' : production && !coversImportedText ? '继续全文分析' : bookPending.length ? '补齐导入全文' : '准备导入全文'}
            </button>
          )}
          {!preparation.running && (prepared || project.storyState?.windows.length) ? (
            <button className="btn btn-ghost" onClick={onReanalyzeBook} disabled={busy || isBrowser || !textConfigured}
              title="重新向文本模型提交全书分析，可能产生文本请求费用。完成后需再次确认阅读计划。">
              强制重新分析整本
            </button>
          ) : null}
          {plan.status !== 'empty' && !preparation.running && plan.status !== 'approved' && (
            <span className="muted">已准备窗口 {formatPreparedRange(plan, project.novel.paragraphs.length)}</span>
          )}
        </div>
      </section>

      )}
      {styleIssue && prepared && !options && <button className="link-button" onClick={() => setOptions(true)}>检查全书风格</button>}
          {production && summary && !planApproved && <div className="reading-notice" data-testid="production-count">
            {needsPrompts===0 && !preparation.running && !styleIssue && <strong>阅读所需提示词已就绪 · </strong>}
            待生成立绘 {summary.portraits} 张 · 背景 {summary.scenes} 张 · 特写 {summary.illustrations} 张 · 共 {summary.total} 张。
            已有可用图片不重复生成，手工插画仍需单独审核。{!imageConfigured && summary.total > 0 && '请先在设置中配置图片服务，已分析内容会保留。'}
          </div>}
          {prepared && (!production || coversImportedText) && (!planApproved || fixed || bookPending.length > 0) && <div className="reading-confirm-bar">
            <div>
              {preparation.running
                ? retry ? `正在自动重试第 ${retry.startIdx + 1}–${retry.endIdx} 段。`
                  : progressive ? '正在准备，当前阅读范围核对通过后即可确认。' : '正在准备，全部窗口通过后可确认。'
                : bookPending.length
                    ? `还有 ${bookPending.length} 个窗口未通过。第 ${bookPending[0].start + 1}–${bookPending[0].end} 段：${protect?'待重试':bookPending[0].reason}`
                : styleIssue ? styleIssue.reason
                : fixed ? '已有画面修复完成，重新确认后才会加入作画队列。'
                : needsReconfirm
                  ? '生成设定已修改，需重新确认后才能继续自动作画。'
                  : planApproved
                    ? `计划已于 ${plan.approvedAt ? new Date(plan.approvedAt).toLocaleString() : '此前'} 确认；阅读器可在后台补齐缺失画面。`
                    : production && !summary?.total ? '当前没有待生成的合格画面。'
                    : fullImages ? '确认后将持续生成已确认范围内的合格画面，停止翻页也可能产生图片服务费用。'
                    : '确认后将自动生成并采用图片，可能产生服务费用。'}
              {needsPrompts > 0 && <div role="status" data-testid="reading-deferred">
                待补齐或复核提示词 · 立绘 {missingCast} · 背景 {missingBackgrounds} · 特写 {missingCloseups}。
                {canFillPrompts ? '可先仅补提示词，文本服务可能计费。' : '手工稿和明确拒绝的内容需单独处理。'}
              </div>}
            </div>
            <div className="reading-confirm-actions">
              {canFillPrompts && <button type="button" className="btn btn-ghost" disabled={busy || preparation.running || !textConfigured || !!repairProgress}
                title="调用文本模型补齐缺失的提示词并独立复核，不生成图片" onClick={onFillPrompts}>仅补提示词</button>}
              {!planApproved && !production && <label className="reading-auto-continue">
                <input type="checkbox" checked={effectiveAutoContinue}
                  onChange={event => setAutoContinueDraft(event.target.checked)} />
                {mode === 'continuous' ? '后台持续分析全文' : '后文自动准备并作画'}
              </label>}
              <button
                className="btn btn-accent btn-lg"
                onClick={() => onConfirmPlan(effectiveAutoContinue)}
                disabled={!canConfirm}
              >
                {production ? (summary?.total === 0 ? '确认制作计划' : '确认批量生成') : fixed ? '确认补画并继续阅读' : planApproved ? '计划已确认'
                  : admission.issues.size ? '开始阅读并自动修复' : '确认并开始阅读'}
              </button>
            </div>
          </div>}

      {planApproved && manualIssues > 0 && !fixed && !bookPending.length &&
        <p className="reading-source-line" data-testid="reading-deferred">
          {manualIssues} 张画面需要查看原文依据或手工修改。</p>}
      </>}
      {!textOnly && art?.cgEnabled && <p className="reading-source-line">特写参考已开启 · 优先准备出镜主角立绘。生成特写时会向火山方舟发送符合条件的立绘与背景，缺图时使用可用参考和文字。个人照片不会自动上传。</p>}
      {!textOnly && <AssetGallery key={project.id} project={project} art={art} selected={requiredCharacterIds}
        onRetryDialogue={onRetryDialogue} onReadAt={onReadAt} onPrioritize={onPrioritize} skipped={admission.issues} repairing={repairing}
        merge={<CharacterMergeControl characters={project.characters}
          disabled={busy || preparation.running || !!repairProgress} onMerge={onMergeCharacters} />}
        repairTools={kind=>!isBrowser && <GalleryRepair key={kind} kind={kind} book={project} actions={sceneReview}
          text={textConfigured} images={imageConfigured} onStart={onStartRepair}
          disabled={busy || preparation.running || assets.running || !!repairProgress}/>}
        notices={{
          illustration: !isBrowser && <CloseupPlanner book={project} text={textConfigured} images={imageConfigured}
            disabled={busy || preparation.running || assets.running || !!repairProgress}
            propose={onProposeBeats} onStart={onStartRepair}/>,
          characters: <>
            {identityProblem && <p className="reading-source-line">{identityProblem}</p>}
          </>,
          background: <>
            {!!project.bookDirection?.length && <p className="reading-source-line">
              {project.bookDirection.length===1 && project.bookDirection[0].start===0 &&
                project.bookDirection[0].end===project.novel.paragraphs.length ? '全文编排' : '分卷编排'}
              {' · '}{project.bookDirection.every(p=>p.checked) ? '已完成独立复核' : '部分范围已转入分批核对'}
              {' · '}转场和缺图见「场景关联」
            </p>}
            {onReplanScenes && coversImportedText && !!project.storyState?.bookPreparation?.sourceChecks && !bookPending.length &&
              <div className="reading-prep-actions">
                {confirmDirection===project.id && <span>将调用文本模型核对全文场景并补提示词，可能产生费用。保留已有图片、角色和特写，完成后需确认新计划。</span>}
                <button className="btn btn-ghost" disabled={busy || isBrowser || !textConfigured || preparation.running || assets.running || !!repairProgress}
                  onClick={()=>{
                    if(confirmDirection!==project.id) { setConfirmDirection(project.id); return; }
                    setConfirmDirection(undefined);
                    onReplanScenes();
                  }}>{confirmDirection===project.id ? '确认重新编排' : 'AI 重新编排场景'}</button>
                {confirmDirection===project.id && <button className="btn btn-ghost" onClick={()=>setConfirmDirection(undefined)}>取消</button>}
              </div>}
            {project.storyState?.windows.some(w=>w.reports.some(r=>r.stage==='staging' && r.status==='failed')) &&
              <p className="reading-source-line">部分场景编排未完成，已保留原有结果。可在场景关联中检查空缺。</p>}
            {!sceneList.some(s => s.type === 'background') && prepared && <p>{emptyScenesMessage}</p>}
            {visibleBackgroundGaps.length > 0 && <p className="reading-source-line">
              背景提示词尚未覆盖{visibleBackgroundGaps.slice(0, 4).map(({ start, end }) =>
                start + 1 === end ? `第 ${end} 段` : `第 ${start + 1}–${end} 段`).join('、')}
              {visibleBackgroundGaps.length > 4 ? `等 ${visibleBackgroundGaps.length} 处` : ''}。没有可沿用的背景时会显示氛围占位。
            </p>}
            {sceneList.length > 0 && environmentProblem && <p className="reading-source-line">{environmentProblem}</p>}
          </>
        }}
        renderCharacter={renderCharacter}
        renderScene={(scene, art) => (
                <SceneCard project={project} art={art}
                  key={`${project.id}:${scene.id}`}
                  scene={scene}
                  narrativeFrame={project ? sceneNarrativeFrame(project, scene) : 'current'}
                  requiredForPlan={requiredSceneIds.has(scene.id)}
                  repairing={repairing.has(scene.id)}
                  issue={admission.issues.get(scene.id)}
                  onUpdatePrompt={next => onUpdateScenePrompt(scene.id, next)}
                  onRetryPrompt={() => onRetryScenePrompt(scene.id)}
                  retryDisabledReason={assets.running && assets.currentId === scene.id ? '此画面正在处理中。' : isBrowser ? '请在桌面应用中生成提示词。'
                    : !textConfigured ? '请先在设置中配置文本模型和连接。'
                    : preparation.running ? '阅读准备完成后可重试。'
                    : busy ? '正在处理其他任务，请稍候。' : undefined}
                  showCharacters={ids => ids.map(id => project.characters.find(character => character.id === id)?.name || id)}
                />
        )}
      />}
    </div>
  );
}
