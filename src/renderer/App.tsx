import { applySceneReview } from '@shared/scene-audit';
import { CLOUDS, isCloud, type CloudProtocol } from '@shared/cloud-images';
import { removeIdlePortraits } from '@shared/portrait-demand';
import { repairTimeline } from '@shared/scene-timeline';
import { cgEnabled } from '@shared/cloud-images';
import { cgPlan } from '@shared/cg-references';
import { acceptRepairImage, repairRow, remainingRepairs, type RepairPlan } from '@shared/repair-plan';
import { executeRepair, repairRecord, failureReason, type Batch } from './repair-runner';
import { MEDIA_PREFIX, setMediaValidator } from '@shared/media-ref';
import { nextReadingImage, readingTaskStatus, type WorkZone } from './reading-tasks';
import { applySceneRepair, requeueScenes, sceneRepairs } from '@shared/scene-repair';
import { applyPortraitRepair, enrollVerifiedPortraits, portraitRepairs, requeuePortraits } from '@shared/portrait-queue';
import { recoverPortraitDrafts } from '@shared/portrait-repair';
import { useBackgroundTasks } from './hooks/useBackgroundTasks';
import { useBookshelf } from './hooks/useBookshelf';
import { useLiveSession } from './hooks/useLiveSession';
import { storyAt } from '@shared/story-entry';
import { useProjectOpen } from './hooks/useProjectOpen';
import { spoilerEnabled } from '@shared/spoiler-protection';
import { projectInstance, readingPosition, samePosition } from '@shared/reading-progress';
import { Activity, Search, Settings2, FilePlus2, FolderOpen, Save, CopyPlus, Check } from 'lucide-react';
import { useShelfLook } from './components/ShelfControls';
import { Brand } from './components/Brand';
import { WorkspaceScenery, type Preview } from './components/ShelfScenery';
import { QuickSearch, TaskDrawer, TaskRecovery } from './components/WorkspacePanels';
import { motion } from 'motion/react';
import { motionTokens } from './arc/motion-tokens';
import { directorCapacity } from '@shared/director-capacity';
import { ReadingModeDialog } from './components/ReadingModeDialog';
import { selectMode, wantsMoreText, wholePlan } from '@shared/reading-mode';
import type { ReadingMode } from '@shared/schema';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createDemoProject } from '@shared/demo-project';
import { createProject } from '@shared/project-utils';
import { planShelfPreview } from '@shared/shelf-preview';
import { StoryStage } from './components/StoryStage';
import { summarizeBook } from '@shared/bookshelf';
import { APP_VERSION, READING_PREPARATION_BATCH_LIMITS } from '@shared/constants';
import { backgroundProfileFingerprint, resolveBackgroundLocation } from '@shared/background-reuse';
import { resolvePresentationBackground } from '@shared/presentation-scene';
import { applyAssetVisualFactsReview } from '@shared/background-presentation';
import { reportSceneAssetIssue, sceneAssetIssue } from '@shared/scene-asset-quality';
import { adoptReusableReadingBackgrounds, applyCharacterPromptRetry, approveReadingCharacter, getBookPreparationPending,
  useProgressiveReading, extendProgressivePlan, getReadingAssetSchedule,
  hasReadingCharacterApproval, readingReviewFingerprint } from '@shared/reading-flow';
import { characterPortraitDescription } from '@shared/reading-quality';
import { AppSettingsSchema, SceneSchema } from '@shared/schema';
import type {
  AppSettings,
  CharacterPromptStatus,
  Project,
  Scene,
  ScenePromptStatus,
  VisualDesign,
  VisualStyle,
  VisualAsset
} from '@shared/schema';
import type { ImageGenerateResult, ImportedComfyWorkflow, ImageTarget, Result } from '@shared/bridge';
import {
  applyGeneratedAsset,
  applyPortraitCutoutResult,
  applyStyleProposal,
  approveCharacterDesign,
  approveVisualStyle,
  attachImportedCharacterAsset,
  confirmCharacterAsset,
  confirmSceneAsset,
  createGeneratedAsset,
  getGenerationContext,
  getScenePromptBlockReason,
  resolveApprovedBase,
  updateCharacterDesign,
  updateVisualStyle
} from '@shared/visual-workflow';
import {
  acceptReadingAssetForPlan,
  applyReadingPreparation,
  approveReadingPlan,
  getPreparationContext,
  getReadingAssetQueue,
  getReadingWindow,
  hasPrepareReading,
  readingIpc,
  safeHasApprovedReadingPlan,
  safeSelectReadingCharacters,
  safeTaskKey,
  setReadingPaused as setReadingPausedFromPlan
} from './reading-flow-api';
import {
  EMPTY_READING_PLAN,
  imageServiceConfigured,
  imageTargetServiceConfigured,
  isDemoProject,
  isPlanPrepared,
  isTransientGenerationError,
  usesCloudGeneration,
  readReadingPlan,
  textServiceConfigured,
  type ReadingPlan
} from './reading';
import { CharacterStudioPage } from './pages/CharacterStudioPage';
import { ScenesPage } from './pages/ScenesPage';
import { ReaderPage } from './pages/ReaderPage';
import { SettingsPage, type KeyDraft, type SettingsTarget } from './pages/SettingsPage';
import { RenpyPage } from './pages/RenpyPage';
import { ReadingSetupPage } from './pages/ReadingSetupPage';
import { inheritSeries } from '@shared/series';
import { bySeriesOrder } from '@shared/shelf-series';
import { SeriesShelf, SeriesManager } from './components/Series';
import { detachSeries } from './components/series-manager-model';
import { BookshelfPage } from './pages/BookshelfPage';

import { QualityEvaluationPage } from './pages/QualityEvaluationPage';
import { WorldBiblePage } from './pages/WorldBiblePage';
import { bootstrapWorldBible, manuallyLinkWorld, setWorldLinkStatus, worldSource } from '@shared/worldbible';
import type { QualityObservations } from '@shared/quality-evaluation';
import { WorkspaceIcon, type WorkspaceIconName } from './components/WorkspaceIcon';
import { mergeSelectedCharacters, type MergeChoice } from '@shared/character-identity';
import { adoptArt, artRecord, prepareArt, restoreArt, saveArtDraft } from '@shared/art-workbench';
import type { ArtActions } from './components/ArtCard';
import { ReadingStatusPanel } from './components/ReadingStatusPanel';
import { inferTargetKind, type AssetKindName } from './visual-helpers';
import type { PortraitCutoutTarget } from '@shared/portrait-cutout';
import { liveCommandPlanAction, liveReaderAvailable, readerEngineOf, resolveReaderEntry } from './live-reader';

const IS_BROWSER = typeof window !== 'undefined' && !window.inkscene;

type PageKey = 'library' | 'novel-import' | 'reading' | 'characters' | 'scenes' | 'reader' | 'renpy' | 'settings' | 'quality' | 'world';

const PAGE_LABELS: Record<PageKey, string> = {
  library: '我的书架', 'novel-import': '导入小说', reading: '作品编辑',
  characters: '角色视觉设计', scenes: '场景 / 分镜', reader: '沉浸式阅读',
  renpy: "Ren’Py 工作区", settings: '设置', quality: '生成质量评测', world: '全书设定库'
};

function uid() {
  return Math.random().toString(36).slice(2, 10);
}

function errorMessage(error: unknown): string {
  return (error as Error)?.message || String(error);
}

if (typeof window !== 'undefined' && window.inkscene) setMediaValidator(() => true);

const emptyImport = {
  title: '未命名小说', text: '', sourceId: '', seriesTitle: '',
  encoding: 'utf-8' as Project['novel']['encoding']
};

function App() {
  const appearance = useShelfLook();
  const [page, setPage] = useState<PageKey>('library');
  const { open: openFile, preferProject, recoveryDialog, chapterDialog, pickChapter,
    storyDialog, pickStory, dismissStory } = useProjectOpen(appearance.look.paused, page==='library' ? '作品库' : '返回'+PAGE_LABELS[page]);
  const [draft, setDraft] = useState(emptyImport);
  const hasDraft = !!(draft.text || draft.title !== emptyImport.title || draft.sourceId || draft.seriesTitle);
  const [seriesView,setSeriesView]=useState<'manage'|'cast'>();
  const [modeDialog, setModeDialog] = useState<{ incoming?: Project } | null>(null);
  const [project, setProject] = useState<Project | null>(null);
  const [filePath, setFilePath] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [shotDiagnostics, setShotDiagnostics] = useState(false);
  const [editorId, setEditorId] = useState<string>();

  const [focusStyle, setFocusStyle] = useState(false);
  const qualitySession = useRef<{ projectId: string; openedAt: number; observations: QualityObservations } | null>(null);
  const [busy, setBusy] = useState(false);
  const [panel,setPanel] = useState<'tasks'|'search'|null>(null);
  const [notice, setNotice] = useState<{text:string}|null>(null);
  const [busyLabel, setBusyLabel] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(() => AppSettingsSchema.parse({ schemaVersion: 1 }));
  const [settingsDraft, setSettingsDraft] = useState<AppSettings | null>(null);
  const [settingsTarget,setSettingsTarget] = useState<SettingsTarget>();
  useEffect(()=>{ if (page!=='settings') setSettingsTarget(undefined); },[page]);
  // Session only. Never include pending credentials in settings drafts or project snapshots.
  const [keyDraft, setKeyDraft] = useState<KeyDraft>({});
  const pendingKeys = keyDraft.text !== undefined || keyDraft.image !== undefined;
  const [keyStatus, setKeyStatus] = useState<{ text: boolean; image: boolean; imagePlatforms?: string[] }>({ text: false, image: false });
  const [connectionChecks, setConnectionChecks] = useState<Partial<Record<'text' | 'image', boolean>>>({});
  const [showBrowserWarn, setShowBrowserWarn] = useState(IS_BROWSER);

  const {
    preparation, setPreparation, preparationProgress, setPreparationProgress, assetState, setAssetState,
    runExclusive, resetBackground, invalidateBackground, imageRequestRef, backgroundImageRequestRef,
    productionAuto, prepTokenRef, prepBusyRef, prepCurrentRef, prepProgressRequestRef, prepAutoBlockedRef,
    assetRunTokenRef, assetRunningRef, assetKickAgainRef, failedKeysRef, priorityKeys, redrawTasksRef,
    attemptsRef, autoPrepIdxRef, editOnlyRef, prevApprovedRef, kickSchedulerRef
  } = useBackgroundTasks(setBusyLabel);
  const [portraitOptimization, setPortraitOptimization] = useState<{ running: boolean; error: string | null }>({
    running: false,
    error: null
  });
  const portraitOptimizationRef = useRef(false);

  const plan = project ? readReadingPlan(project) : EMPTY_READING_PLAN;
  // The approval gate does not depend on the current page or task animation.
  const planApproved = useMemo(() => !!project && safeHasApprovedReadingPlan(project),
    [project?.id, project?.instanceId, project?.novel, project?.readingPlan, project?.visualStyle,
      project?.characters, project?.scenes, project?.storyState, project?.worldBible, project?.dialogueLines, project?.visualShots]);

  const projRef = useRef<Project | null>(project);
  const revisionRef = useRef(0);
  const operationRef = useRef(0);
  const busyRef = useRef(false);
  const batchRef = useRef<Batch | null>(null);
  const [batch, setBatch] = useState<Batch | null>(null);
  const [repairReport, setRepairReport] = useState('');
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  const settingsRef = useRef<AppSettings | null>(settings);
  settingsRef.current = settings;
  const keyStatusRef = useRef(keyStatus);
  keyStatusRef.current = keyStatus;
  const assetStateRef = useRef(assetState);
  assetStateRef.current = assetState;

  const textConfigured = textServiceConfigured(settings, keyStatus, IS_BROWSER);
  const imageConfigured = imageServiceConfigured(settings, keyStatus, IS_BROWSER);

  useEffect(() => {
    projRef.current = project;
  }, [project]);

  useEffect(() => {
    const prevent = (event: BeforeUnloadEvent) => {
      if ((dirty && project) || hasDraft || pendingKeys) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', prevent);
    return () => window.removeEventListener('beforeunload', prevent);
  }, [dirty, project, hasDraft, pendingKeys]);

  useEffect(() => {
    if (IS_BROWSER) return;
    window.inkscene.getSettings().then(result => {
      if (result.ok) {
        setSettings(result.data.settings);
        setKeyStatus(result.data.keyStatus);
        if (result.data.credentialWarning) setError(result.data.credentialWarning);
      } else {
        setError(result.error);
      }
    });
  }, []);

  const { orphanReader, unlinked, snapshots, setSnapshots, recentProjects, refreshBookshelf, checkpoint, shelfLoaded, favorites, toggleFavorite } = useBookshelf(setError);
  useEffect(() => { setConnectionChecks({}); }, [settings]);

  // Suppress a switch warning only when the sole change is a bookmark that
  // reached this copy's shelf record. Keep normal Save and unsaved edit guards.
  const bookmarkOnly = useRef<{ position: Project['readingProgress']; saved: Promise<boolean> }>();
  const markDirty = useCallback(() => { dirtyRef.current = true; setDirty(true); }, []);

  // Persist in-flight jobs as paused. Restoring a checkpoint must never
  // spend money based on a previous batch confirmation.
  const persistentSnapshot = useCallback((book: Project) => {
    const run = batchRef.current;
    return run && run.plan.project.id === book.id && !book.readingPlan.paused
      ? { ...book, readingPlan: { ...book.readingPlan, paused: true } } : book;
  }, []);

  const commitProject = useCallback((next: Project) => {
    if (next.series && (projRef.current?.characters!==next.characters || projRef.current.visualStyle!==next.visualStyle || projRef.current.series!==next.series))
      next=inheritSeries(next);
    const stamped = { ...next, instanceId: projRef.current?.instanceId, updatedAt: new Date().toISOString() };
    revisionRef.current += 1;
    const before = projRef.current;
    if (before?.spoilerProtection !== next.spoilerProtection || before?.series !== next.series || before?.readingPlan !== next.readingPlan || before.repairJob !== next.repairJob || before.continuousArt !== next.continuousArt || before.characters !== next.characters ||
        before.scenes !== next.scenes || before.storyState !== next.storyState || before.visualStyle !== next.visualStyle)
      void checkpoint(persistentSnapshot(stamped));
    const previousBookmark = bookmarkOnly.current;
    bookmarkOnly.current = undefined;
    if (before?.readingProgress !== next.readingProgress && next.readingProgress.liveSourceStart !== undefined && !IS_BROWSER) {
      const saved = window.inkscene.rememberPosition(projectInstance(stamped), stamped.readingProgress, summarizeBook(stamped))
        .then(result => {
          if (!result.ok) setError('记录阅读进度失败，请手动保存。');
          return result.ok && result.data;
        })
        .catch(() => { setError('记录阅读进度失败，请手动保存。'); return false; });
      if (before && (!dirtyRef.current || previousBookmark?.position === before.readingProgress) &&
          (Object.keys({...before, ...stamped}) as (keyof Project)[]).every(key =>
            key === 'readingProgress' || key === 'updatedAt' || before[key] === stamped[key])) {
        bookmarkOnly.current = { position: stamped.readingProgress, saved };
      }
    }
    projRef.current = stamped;
    setProject(stamped);
    markDirty();
  }, [markDirty, checkpoint, persistentSnapshot]);

  const replaceProject = useCallback((input: Project, nextDirty: boolean) => {
    bookmarkOnly.current = undefined;
    const next = recoverPortraitDrafts(input);
    if (!IS_BROWSER && window.inkscene.retainMedia) {
      const urls = new Set<string>();
      function collect(value: unknown) {
        if (!value || typeof value !== 'object') return;
        for (const [key, item] of Object.entries(value)) {
          if (key === 'dataUrl' && typeof item === 'string' && item.startsWith(MEDIA_PREFIX)) urls.add(item);
          else if (typeof item === 'object') collect(item);
        }
      }
      collect(next.series);
      collect(next.characters);
      collect(next.scenes);
      void window.inkscene.retainMedia([...urls]);
    }
    if (next !== input) {
      const count = next.characters.filter((c,i) => c !== input.characters[i]).length;
      setNotice({ text: '已为 ' + count + ' 个角色补齐立绘草稿，自动生成开启后将继续修复' });
    }
    qualitySession.current = { projectId: next.id, openedAt: Date.now(), observations: {} };
    revisionRef.current += 1;
    projRef.current = next;
    setProject(next);
    setDirty(nextDirty || next !== input);
  }, []);

  const markRead = useCallback((basis: NonNullable<QualityObservations['firstReadableBasis']>) => {
    const open = qualitySession.current;
    if (!open || open.observations.firstReadableMs !== undefined) return;
    open.observations.firstReadableMs = Math.max(0, Date.now() - open.openedAt);
    open.observations.firstReadableBasis = basis;
  }, []);
  const markClassicText = useCallback(() => markRead('classic-text'), [markRead]);
  const markClassicBackground = useCallback(() => {
    const open = qualitySession.current;
    if (!open || open.observations.firstBackgroundMs !== undefined) return;
    open.observations.firstBackgroundMs = Math.max(0, Date.now() - open.openedAt);
    open.observations.firstBackgroundBasis = 'classic-image-load';
  }, []);

  function observeGenerated(projectId: string, data: ImageGenerateResult, adopted: boolean, reason: string | null) {
    const open = qualitySession.current;
    if (!open || open.projectId !== projectId) return;
    const reused = data.backgroundOutcome === 'reused' || data.backgroundOutcome === 'joined' || !!data.reusedFromSceneId;
    open.observations.generation = [...(open.observations.generation ?? []).slice(-249),
      { target: data.targetId, assetId: data.asset.meta?.id ?? null, adopted, reused, reason }];
  }

  const updateProject = useCallback((updater: (project: Project) => Project): boolean => {
    const current = projRef.current;
    if (!current) return false;
    try {
      commitProject(updater(current));
      return true;
    } catch (exception) {
      setError(errorMessage(exception));
      return false;
    }
  }, [commitProject]);

  async function updateWorldBible(scan: boolean, candidateId?: string, retry = false) {
    const current = projRef.current;
    if (!current) throw new Error('请先打开小说项目。');
    const revision = revisionRef.current;
    const output = IS_BROWSER && scan ? { ok: true as const, data: bootstrapWorldBible(current) }
      : scan ? await window.inkscene.bootstrapWorldBible(current)
        : await window.inkscene.refineWorldBible(current, { budget: 1, candidateId, retry });
    if (!output.ok) throw new Error(output.error);
    if (revisionRef.current !== revision || projRef.current?.id !== current.id ||
        output.data.source !== worldSource(current)) throw new Error('项目已更新，可以对最新版本重新提交核对。');
    commitProject({ ...current, worldBible: output.data });
  }

  function reviseWorldBible(action: (project: Project) => Project) {
    const current = projRef.current;
    if (!current) throw new Error('请先打开小说项目。');
    commitProject(action(current));
  }

  const guardReplace = useCallback(async (): Promise<boolean> => {
    if (busyRef.current) return false;
    if (!dirtyRef.current || !projRef.current) return true;
    const ok = window.confirm('当前项目有未保存的更改，确定要丢弃吗？');
    return ok;
  }, []);

  const runBusy = async <T,>(label: string, fn: () => Promise<T>, exclusive = true): Promise<T | null> => {
    if (busyRef.current) return null;
    busyRef.current = true;
    const operation = ++operationRef.current;
    setBusy(true);
    setBusyLabel(label);
    setError(null);
    try {
      const execute = async () => {
        if (operation !== operationRef.current) return null;
        return fn();
      };
      const result = await (exclusive ? runExclusive(execute) : execute());
      if (operation !== operationRef.current) return null;
      if (result && typeof result === 'object' && 'ok' in result && (result as { ok: boolean }).ok === false && 'error' in result) {
        setError(String((result as { error: unknown }).error));
      }
      return result;
    } catch (exception) {
      if (operation === operationRef.current) setError(errorMessage(exception));
      return null;
    } finally {
      if (operation === operationRef.current) {
        busyRef.current = false;
        setBusy(false);
        setBusyLabel('');
      }
    }
  };

  const runImageBusy = async <T,>(label: string, fn: (requestId: string) => Promise<T>): Promise<T | null> => {
    if (busyRef.current) return null;
    const requestId = `img-${Date.now().toString(36)}-${uid()}`;
    imageRequestRef.current = requestId;
    try {
      return await runBusy(label, () => fn(requestId));
    } finally {
      if (imageRequestRef.current === requestId) imageRequestRef.current = null;
    }
  };

  const queueInfo = useMemo(() => {
    const ids = new Set<string>();
    if (!project || !planApproved || plan.paused ||
        ((assetState.running || preparation.running) && page !== 'reading' && panel !== 'tasks'))
      return { ids, count: 0 };
    try {
      const queue = [...getReadingAssetQueue(project,undefined,undefined,!!settings && cgEnabled(settings.imageProvider)), ...redrawTasksRef.current.values()];
      for (const item of queue) {
        if (imageTargetServiceConfigured(item, settings, keyStatus, IS_BROWSER)) ids.add(item.id);
      }
      return { ids, count: new Set(queue.map(item => item.id)).size };
    } catch { return { ids, count: -1 }; }
  }, [project, page, panel, planApproved, plan.paused, settings, keyStatus, assetState.running, preparation.running]);
  const queuedArt = queueInfo.ids;
  const taskStatus = project ? readingTaskStatus(project, {
    approved: planApproved, paused: plan.paused || editOnlyRef.current, preparing: preparation.running,
    analysisError: !!preparation.error, generating: assetState.running, zone: assetState.zone,
    failed: assetState.failures.length, queued: queueInfo.count, imageConfigured, textConfigured
  }) : '';


  // ---- live reader bridge wiring ----
  const { liveSession, liveSessionRef, liveStopping, liveCommandRef, sendLiveUpdate, stopLiveReader, startLiveReader } =
    useLiveSession({ glass: appearance.look, separateReader:settings?.separateReader, project, persistentSnapshot, projRef, preferProject, assetState, preparation, taskStatus, setError, setPage, commitProject,
      onProgress: () => {
        markRead('native-progress');
        queueMicrotask(() => { triggerAutoPreparation(); kickSchedulerRef.current(); });
      } });

  const openReaderRoute = useCallback(() => {
    if (editOnlyRef.current && projRef.current?.readingMode !== 'production') {
      editOnlyRef.current = false;
      queueMicrotask(() => { triggerAutoPreparation(); kickSchedulerRef.current(); });
    }
    const snapshot = projRef.current;
    if (!snapshot) return;
    const engine = readerEngineOf(settingsRef.current);
    if (resolveReaderEntry(engine, liveReaderAvailable()) === 'classic') {
      if (engine === 'live') {
        setError('Ren\'Py 实时阅读接口尚未就绪；已打开经典阅读器。');
      }
      setPage('reader');
      return;
    }
    return startLiveReader(snapshot);
  }, [startLiveReader]);

  const focusLiveReader = useCallback(() => {
    const snapshot = projRef.current;
    if (!snapshot) return;
    // 重复 start 由主进程聚焦现有窗口；本地 liveLaunchingRef 防止并发重复创建。
    void startLiveReader(snapshot);
  }, [startLiveReader]);

  const prepareForProjectSwitch = useCallback(() => {
    // 项目切换请求游戏停止/关闭桥；主进程仍拥有真实 Ren'Py 进程生命周期。
    void stopLiveReader();
    preferProject.current = false;
    batchRef.current = null;
    setBatch(null);
    setRepairReport('');
    resetBackground();
  }, [preferProject, resetBackground, stopLiveReader]);

  // ---- header actions ----
  function closeCurrentProject() {
    prepareForProjectSwitch();
    setProject(null);
    projRef.current = null;
    setFilePath(null);
    setDirty(false);
  }

  const handleNew = async () => {
    if (hasDraft && !window.confirm('放弃尚未导入的草稿并新建作品？')) return;
    if (!await guardReplace()) return;
    setDraft(emptyImport);
    closeCurrentProject();
    navigateWorkspace('novel-import');
  };

  async function enterActiveStory() {
    const current = projRef.current;
    if (!current) return;
    if (liveSessionRef.current || isDemoProject(current)) return openReaderRoute();
    try {
      const action = await pickStory(current, pinKey);
      const book = projRef.current;
      if (!action || !book || projectInstance(current) !== projectInstance(book) || current.novel.fullText !== book.novel.fullText) return;
      preferProject.current = true;
      if (action.kind === 'start') commitProject(storyAt(book, 0, true));
      if (action.kind === 'load') await startLiveReader(book, action.choice);
      else await openReaderRoute();
    } finally {
      dismissStory();
    }
  }

  const handleOpen = async (recentId?: string, edit = false, destination?: 'start' | 'chapters', seriesTab?:'manage'|'cast') => {
    if (IS_BROWSER) {
      setError('浏览器预览模式不支持打开本地项目文件。');
      return;
    }
    // File I/O does not need the AI request lock. Keep the active book running
    // until a valid replacement has been explicitly accepted.
    const result = await runBusy('打开项目', () => openFile(recentId, async () => {
      const pending = bookmarkOnly.current;
      if (filePath && pending && await pending.saved && pending === bookmarkOnly.current &&
          pending.position === projRef.current?.readingProgress) return null;
      const active = projRef.current;
      return dirtyRef.current && active ? active.novel.title || active.name || '未命名作品' : null;
    }, destination,
      recentId && !edit && !destination ? (recentProjects.find(b => b.id === recentId)?.recoveryKey || recentId) : undefined), false);
    if (result?.ok && result.data) {
      prepareForProjectSwitch();
      const next = result.data.project;
      preferProject.current = result.data.selected;
      replaceProject(next, result.data.recovered);
      setFilePath(result.data.filePath);
      void refreshBookshelf();
      const engine = readerEngineOf(settingsRef.current);
      if (seriesTab) {
        // The shelf dialog uses the same file switch and unsaved-work protection
        // as the editor. Opening it must not start reading or queue generation.
        editOnlyRef.current = true;
        setSeriesView(seriesTab);
      } else if (edit || (next.readingMode === 'production' && !destination && !recentId)) {
        editOnlyRef.current = true;
        navigateWorkspace('reading');
      } else if (recentId) {

        try {
          if (!result.data.load && resolveReaderEntry(engine, liveReaderAvailable()) === 'classic') setPage('reader');
          else await startLiveReader(projRef.current ?? next, result.data.load);
        } finally {
          dismissStory();
        }
      } else {
        setPage(safeHasApprovedReadingPlan(next) && engine === 'classic' ? 'reader' : 'reading');
      }
    }
  };

  async function chaptersFromShelf(id: string) {
    if (id !== 'active') return handleOpen(id, false, 'chapters');
    const current = projRef.current;
    if (!current || liveSession) return;
    const index = await pickChapter(current);
    if (index === null || projRef.current?.id !== current.id) return;
    jumpToChapter(index);
  }

  function jumpToChapter(index:number) {
    if (!projRef.current || liveSession) return;
    preferProject.current = true;
    commitProject(storyAt(projRef.current, index));
    openReaderRoute();
  }

  async function removeFromShelf(id: string, trashKey?: string) {
    const active = id === 'active';
    if (busyRef.current || (active && (assetRunningRef.current || prepBusyRef.current || liveSession))) return false;
    const current = projRef.current;
    const entryId = active ? recentProjects.find(book => book.filePath.toLowerCase() === filePath?.toLowerCase())?.id : id;
    if (entryId) {
      const result = await runBusy('移出书库', () => window.inkscene.removeFromShelf(entryId, trashKey), false);
      if (!result?.ok || !result.data) return false;
    } else if (filePath || !active || !current || trashKey) {
      setError('书库记录已变化，请刷新后重试。');
      return false;
    }
    if (active && current === projRef.current) closeCurrentProject();
    lastPreview.current = undefined;
    setNotice({text:trashKey ? '项目文件已移至系统回收站' : entryId ? '已从书库移除，项目文件已保留' : '已关闭未保存的作品'});
    await refreshBookshelf();
    return true;
  }

  const handleSave = async (saveAs = false) => {
    if (!project || page === 'novel-import') return;
    if (IS_BROWSER) {
      setError('浏览器预览模式不支持保存项目文件。可导出 JSON 备份。');
      return;
    }
    const snapshot = projRef.current;
    if (!snapshot) return;
    const result = await runBusy('保存项目', () => window.inkscene.saveProject(persistentSnapshot(snapshot), saveAs), false);
    if (result?.ok && result.data && projRef.current?.id === snapshot.id) {
      setFilePath(result.data.filePath);
      const unchanged = projRef.current === snapshot;
      if (result.data.instanceId) {
        const copy = { ...projRef.current, instanceId: result.data.instanceId };
        projRef.current = copy;
        setProject(copy);
        void checkpoint(persistentSnapshot(copy));
      }
      if (unchanged) setDirty(false);
      setNotice({text:unchanged ? '已保存《' + snapshot.name + '》' : '已保存，后续更改仍需保存'});
      await refreshBookshelf(filePath ? undefined : {draftKey:projectInstance(snapshot), filePath:result.data.filePath});
      return unchanged;
    }
    return false;
  };

  function addSequel(id:string) {
    if (hasDraft && draft.sourceId !== id && !window.confirm('放弃尚未导入的草稿并添加续集？')) return;
    setSeriesView(undefined);
    if (draft.sourceId !== id) setDraft({...emptyImport, sourceId:id});
    navigateWorkspace('novel-import');
  }

  function manageSeries(id:string,tab:'manage'|'cast') {
    if(id==='active')setSeriesView(tab);
    else void handleOpen(id,true,undefined,tab);
  }

  const handleRecoverReading = async () => {
    if (IS_BROWSER || projRef.current || !window.inkscene.liveReaderRecovery) return;
    const result = await runBusy('恢复上次实时阅读', () => window.inkscene.liveReaderRecovery());
    if (!result?.ok) return;
    if (!result.data) {
      setError('没有可恢复的实时阅读项目。');
      return;
    }
    if (projRef.current) return;
    prepareForProjectSwitch();
    editOnlyRef.current = true;
    replaceProject(result.data, true);
    setFilePath(null);
    setPage('reading');
  };

  const handleDemo = async () => {
    if (!await guardReplace()) return;
    prepareForProjectSwitch();
    const demo = createDemoProject();
    replaceProject(demo, false);
    setFilePath(null);
    setPage('reading');
  };

  const handleCancel = async () => {
    operationRef.current++;
    busyRef.current = false;
    imageRequestRef.current = null;
    backgroundImageRequestRef.current = null;
    // 全局取消也必须作废后台令牌，避免被取消的图片任务立刻重启队列。
    invalidateBackground(false);
    if (batchRef.current) { batchRef.current.stop = true; batchRef.current.paused = true; finishRepair(); }
    if (IS_BROWSER) {
      setBusy(false);
      setBusyLabel('');
      return;
    }
    await window.inkscene.cancelRequests();
    setBusy(false);
    setBusyLabel('');
  };

  // ---- preparation scheduler ----
  const startPreparation = async (options: { automatic: boolean; fromDrive?: boolean; firstWindow?: boolean;
    range?: { startIdx: number; endIdx: number }; forceReanalysis?: boolean; scenesOnly?: boolean; promptsOnly?:boolean }) => {
    if (IS_BROWSER) return;
    if (prepBusyRef.current) return;
    if (!options.automatic) prepAutoBlockedRef.current = false;
    if (assetRunningRef.current && !options.fromDrive) {
      setPreparation(previous => ({
        ...previous,
        running: false,
        error: '阅读画面生成正在进行；请稍候再重试阅读准备，以免两者同时改动项目。'
      }));
      return;
    }
    const api = readingIpc();
    if (!hasPrepareReading(api)) {
      setPreparation(previous => ({
        ...previous,
        running: false,
        error: '桌面阅读准备接口尚未就绪；请更新应用后端后重试。'
      }));
      if (options.automatic) prepAutoBlockedRef.current = true;
      return;
    }
    const snapshot = projRef.current;
    if (!snapshot) return;


    const plan = readReadingPlan(snapshot);
    const progressive = !!snapshot.storyState?.bookPreparation?.pace;
    if(options.promptsOnly) productionAuto.current=false;
    const producing = snapshot.readingMode === 'production' && !options.range && !options.forceReanalysis && !options.promptsOnly;
    if (snapshot.readingMode === 'text') { setModeDialog({}); return; }
    const step = options.automatic ? progressive : (options.firstWindow || producing) && useProgressiveReading(snapshot);
    const wholeBook = !!step || (!options.automatic && (!options.range ||
      (plan.startIdx === 0 && (progressive || plan.endIdx === snapshot.novel.paragraphs.length) && !!snapshot.storyState?.bookPreparation)));
    if (options.automatic) {
      if (!safeHasApprovedReadingPlan(snapshot) || plan.paused || !plan.autoContinue) return;
    }

    let range: { startIdx: number; endIdx: number };
    try {
      range = options.range ?? (wholeBook ? { startIdx: 0, endIdx: snapshot.novel.paragraphs.length } : getReadingWindow(
        snapshot,
        options.automatic && plan.endIdx > 0 ? plan.endIdx : snapshot.readingProgress.paragraphIdx,
        READING_PREPARATION_BATCH_LIMITS
      ));
    } catch (exception) {
      if (options.automatic) prepAutoBlockedRef.current = true;
      setPreparation(previous => ({
        ...previous,
        running: false,
        error: `无法确定阅读窗口：${errorMessage(exception)}`
      }));
      return;
    }
    if (range.startIdx >= range.endIdx) {
      if (options.automatic) prepAutoBlockedRef.current = true;
      setPreparation(previous => ({
        ...previous,
        running: false,
        error: '当前阅读位置之后没有可准备的原文段落。'
      }));
      return;
    }

    const requestId = `prep-${Date.now().toString(36)}-${uid()}`;
    const token = ++prepTokenRef.current;
    const currentRequest = { requestId, automatic: options.automatic, wholeBook: wholeBook && !step, submitted: false };
    prepCurrentRef.current = currentRequest;
    prepBusyRef.current = true;
    prepProgressRequestRef.current = requestId;
    setPreparationProgress({
      requestId,
      stage: 'analysis',
      completed: 0,
      total: 0,
      message: producing ? '正在分批分析全文…' : step ? (options.automatic ? '继续准备下一窗口…' : '优先准备开头，完成后即可确认阅读…')
        : options.promptsOnly ? '正在补齐并复核提示词，不生成图片…' : options.scenesOnly ? '正在重新编排场景…' : options.range ? '开始重新分析所选窗口…' : options.forceReanalysis && wholeBook ? '开始强制重新分析整本…'
        : wholeBook ? '开始分批准备导入全文…' : options.automatic ? '继续准备下一阅读窗口…' : '开始准备当前阅读窗口…'
    });
    setPreparation({
      running: true,
      requestId,
      error: null,
      startIdx: range.startIdx,
      endIdx: range.endIdx,
      automatic: options.automatic
    });

    try {
      const prepare = api.prepareReading;
      const result = await runExclusive(async () => {
        if (prepTokenRef.current !== token) return null;
        currentRequest.submitted = true;
        return prepare(snapshot, range.startIdx, range.endIdx, requestId, wholeBook, options.forceReanalysis,
          options.promptsOnly ? 'prompts' : options.scenesOnly ? 'scenes' : step ? 'next' : wholeBook ? 'full' : undefined);
      });
      if (!result) return;
      if (prepTokenRef.current !== token) return;

      if (!result.ok) {
        if (options.automatic) prepAutoBlockedRef.current = true;
        setPreparation({
          running: false,
          requestId: null,
          error: result.error || 'AI 准备失败，请检查文本模型设置后重试。',
          startIdx: range.startIdx,
          endIdx: range.endIdx,
          automatic: options.automatic
        });
        return;
      }

      const current = projRef.current;
      if (!current || current.id !== snapshot.id) {
        setPreparation(previous => ({ ...previous, running: false, requestId: null, error: '项目已切换，准备结果已丢弃。' }));
        return;
      }

      let currentContext: string;
      try {
        currentContext = getPreparationContext(current);
      } catch (exception) {
        if (options.automatic) prepAutoBlockedRef.current = true;
        setPreparation(previous => ({ ...previous, running: false, requestId: null, error: `无法校验准备上下文：${errorMessage(exception)}` }));
        return;
      }
      if (result.data.projectId !== snapshot.id || result.data.contextToken !== currentContext) {
        if (options.automatic) prepAutoBlockedRef.current = true;
        setPreparation(previous => ({
          ...previous,
          running: false,
          requestId: null,
          error: '准备期间风格、角色、场景或素材已变化，本次结果已丢弃；请重新发起。'
        }));
        return;
      }

      try {
        const draft = recoverPortraitDrafts(applyReadingPreparation(current, result.data));
        let next = options.automatic && step ? extendProgressivePlan(current, draft) : draft;
        const problem = producing && getBookPreparationPending(next).find(row => row.start < next.readingPlan.endIdx);
        if (producing && !problem && !result.data.interrupted) {
          if (wholePlan(next)) {
            if (productionAuto.current) {
              productionAuto.current = false;
              // Keep the complete draft recoverable even if approval fails.
              commitProject(next);
              next = approveReadingPlan(next, false);
            }
          } else if (next.readingPlan.endIdx > plan.endIdx || getBookPreparationPending(next).length < getBookPreparationPending(snapshot).length) {
            window.setTimeout(() => {
              if (prepTokenRef.current === token && projRef.current?.id === snapshot.id &&
                  !editOnlyRef.current && !projRef.current.readingPlan.paused)
                void startPreparation({ automatic: false, firstWindow: true });
            }, 60);
          }
        }
        prepAutoBlockedRef.current = false;
        commitProject(next);
        setPreparation(previous => ({ ...previous, running: false, requestId: null,
          error: problem ? problem.reason : result.data.interrupted ? '已停止准备并保留完成的窗口，可继续补齐导入全文。' : null }));
        if (options.automatic && !step) setPage(previous => previous === 'reader' ? 'reading' : previous);
        queueMicrotask(() => kickSchedulerRef.current());
      } catch (exception) {
        if (options.automatic) prepAutoBlockedRef.current = true;
        setPreparation(previous => ({
          ...previous,
          running: false,
          requestId: null,
          error: errorMessage(exception)
        }));
      }
    } catch (exception) {
      if (prepTokenRef.current === token) {
        if (options.automatic) prepAutoBlockedRef.current = true;
        setPreparation(previous => ({
          ...previous,
          running: false,
          requestId: null,
          error: errorMessage(exception)
        }));
      }
    } finally {
      if (prepCurrentRef.current?.requestId === requestId) {
        prepCurrentRef.current = null;
        prepBusyRef.current = false;
      }
      if (prepProgressRequestRef.current === requestId) prepProgressRequestRef.current = null;
      if (prepTokenRef.current === token) {
        const latest = projRef.current;
        if (latest && safeHasApprovedReadingPlan(latest)) {
          if (step && options.automatic) queueMicrotask(() => triggerAutoPreparation());
          queueMicrotask(() => kickSchedulerRef.current());
        }
      }
    }
  };

  const cancelPreparation = () => {
    productionAuto.current = false;
    const current = prepCurrentRef.current;
    if (current?.automatic) prepAutoBlockedRef.current = true;
    if (!IS_BROWSER && current?.wholeBook && current.submitted) {
      prepProgressRequestRef.current = null;
      setPreparationProgress(previous => previous && { ...previous, stage: 'analysis', retry: undefined,
        message: '正在停止并保留已完成的窗口…' });
      void window.inkscene.cancelRequests();
      return;
    }
    prepTokenRef.current += 1;
    prepCurrentRef.current = null;
    prepBusyRef.current = false;
    prepProgressRequestRef.current = null;
    setPreparationProgress(null);
    setPreparation(previous => ({ ...previous, running: false, requestId: null, error: '已取消本次准备。' }));
    if (!IS_BROWSER) void window.inkscene.cancelRequests();
  };

  const retryPreparation = () => {
    editOnlyRef.current = false;
    if (preparation.automatic) {
      const current = projRef.current;
      const plan = current ? readReadingPlan(current) : EMPTY_READING_PLAN;
      if (current && safeHasApprovedReadingPlan(current) && !plan.paused && plan.autoContinue) {
        prepAutoBlockedRef.current = false;
        void startPreparation({ automatic: true });
      } else {
        setPreparation(previous => ({ ...previous, error: '阅读计划已暂停或失效；请先在作品编辑页重新确认。' }));
      }
      return;
    }
    prepAutoBlockedRef.current = false;
    void startPreparation({ automatic: false, firstWindow: !!projRef.current && !isPlanPrepared(readReadingPlan(projRef.current)) });
  };

  function chooseMode(mode: ReadingMode, automatic: boolean, fullImages = false, series?:Project["series"]) {
    const incoming = modeDialog?.incoming;
    const source = incoming ?? projRef.current;
    if (!source) return;
    setModeDialog(null);
    const scope = fullImages ? 'all' : 'nearby';
    // A range-only change preserves the text switch, pause state, and in-flight work.
    // The scheduler consults the latest scope before selecting another image.
    if (!incoming && mode === 'continuous' && source.readingMode === mode) {
      commitProject({ ...source, continuousArt: scope });
      if (fullImages) queueMicrotask(() => kickSchedulerRef.current());
      return;
    }
    if (incoming) prepareForProjectSwitch();
    else {
      invalidateBackground(true);
      prepAutoBlockedRef.current = false;
      autoPrepIdxRef.current = null;
      prevApprovedRef.current = false;
      editOnlyRef.current = false;
    }
    const next = selectMode(incoming && series ? {...source,series} : source, mode, scope);
    productionAuto.current = automatic;
    if (incoming) {
      setDraft(emptyImport);
      replaceProject(next, true);
      setFilePath(null);
      void checkpoint(next);
    } else commitProject(next);
    navigateWorkspace('reading');
    if (mode === 'text') return;
    if (mode === 'production') {
      if (!wholePlan(next)) void startPreparation({ automatic: false, firstWindow: true });
      else if (automatic) { productionAuto.current = false; confirmReadingPlan(false); }
      return;
    }
    if (safeHasApprovedReadingPlan(next)) {
      queueMicrotask(() => { triggerAutoPreparation(); kickSchedulerRef.current(); });
    } else if (!isPlanPrepared(readReadingPlan(next))) maybeAutoPrepareInitial(next);
  }

  async function forgetWork(key: string) {
    const result = await runBusy('删除恢复点', () => window.inkscene.forgetWork(key), false);
    if (result?.ok) setSnapshots(entries => entries.filter(item => item.key !== key));
  }

  async function restoreWork(key: string) {
    if (!await guardReplace()) return;
    const result = await runBusy('载入任务恢复点', () => window.inkscene.recoverWork(key));
    if (!result?.ok) return;
    prepareForProjectSwitch();
    editOnlyRef.current = true;
    const restored = result.data;
    replaceProject(safeHasApprovedReadingPlan(restored) ? setReadingPausedFromPlan(restored, true) : restored, true);
    setFilePath(null);
    navigateWorkspace('reading');
  }

  const maybeAutoPrepareInitial = (next: Project) => {
    if (IS_BROWSER) return;
    if (readReadingPlan(next).status !== 'empty') return;
    if (!textServiceConfigured(settingsRef.current, keyStatusRef.current, IS_BROWSER)) return;
    if (prepBusyRef.current) return;
    void startPreparation({ automatic: false, firstWindow: true });
  };

  function shouldAutoPrepare(current: Project, plan: ReadingPlan): boolean {
    if (batchRef.current) return false;
    if (!isPlanPrepared(plan)) return false;
    if (!plan.autoContinue || plan.paused) return false;
    if (!safeHasApprovedReadingPlan(current)) return false;
    if (plan.endIdx >= current.novel.paragraphs.length) return false;
    if (!textServiceConfigured(settingsRef.current, keyStatusRef.current, IS_BROWSER)) return false;
    if (prepBusyRef.current || prepAutoBlockedRef.current) return false;
    const index = current.readingProgress.paragraphIdx;
    if (!wantsMoreText(current)) return false;
    const marker = `${current.id}:${plan.endIdx}:${index}`;
    return autoPrepIdxRef.current !== marker;
  }

  function triggerAutoPreparation() {
    if (editOnlyRef.current) return;
    if (IS_BROWSER || prepBusyRef.current) return;
    const current = projRef.current;
    if (!current) return;
    const plan = readReadingPlan(current);
    if (!shouldAutoPrepare(current, plan)) return;
    if (assetRunningRef.current) {
      assetKickAgainRef.current = true;
      return;
    }
    if (current.storyState?.bookPreparation?.pace && (settingsRef.current?.imageProvider.enabled || pendingRepairs(current).length)) {
      kickSchedulerRef.current();
      return;
    }
    autoPrepIdxRef.current = `${current.id}:${plan.endIdx}:${current.readingProgress.paragraphIdx}`;
    void startPreparation({ automatic: true });
  }

  // ---- automatic image production ----
  const recordAssetFailure = (key: string, label: string, message: string, scenePromptId?: string) => {
    const active = batchRef.current;
    if (active) active.failures.set(key.split(':')[2],failureReason(message,true));
    failedKeysRef.current.add(key);
    setAssetState(previous => ({
      ...previous,
      failures: [
        ...previous.failures.filter(item => item.key !== key),
        { key, label, error: message, scenePromptId }
      ]
    }));
  };

  const generateReadingAsset = async (target: ImageTarget, token: number, projectId: string, zone: WorkZone, fresh = false): Promise<boolean> => {
    if (IS_BROWSER) return false;
    const snapshot = projRef.current;
    if (!snapshot || snapshot.id !== projectId) return false;
    const plan = readReadingPlan(snapshot);
    const explicit = batchRef.current;
    if (explicit ? explicit.stop || !explicit.plan.ids.has(target.id) : plan.paused || !safeHasApprovedReadingPlan(snapshot)) return false;
    if (!imageTargetServiceConfigured(target, settingsRef.current, keyStatusRef.current, IS_BROWSER)) return false;

    const key = safeTaskKey(snapshot, target);
    const label = targetIdLabel(snapshot, target);
    if (target.type === 'scene') {
      const problem = getScenePromptBlockReason(snapshot, target.id);
      if (problem) {
        recordAssetFailure(key, label, problem, target.id);
        return false;
      }
    }
    let contextToken: string;
    try {
      contextToken = getGenerationContext(snapshot, target);
    } catch (exception) {
      recordAssetFailure(key, label, errorMessage(exception));
      return false;
    }

    const cloudRequest = usesCloudGeneration(target, settingsRef.current);
    const maxAttempts = explicit || cloudRequest ? 1 : 2;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (assetRunTokenRef.current !== token) return false;
      const live = projRef.current;
      if (!live || live.id !== projectId) return false;
      const livePlan = readReadingPlan(live);
      if (explicit ? explicit.stop || batchRef.current !== explicit : livePlan.paused || !safeHasApprovedReadingPlan(live)) return false;

      const requestId = `bg-${Date.now().toString(36)}-${uid()}`;
      backgroundImageRequestRef.current = requestId;
      setAssetState(previous => ({
        ...previous,
        running: true,
        currentLabel: label, currentId: target.id, zone,
        phase: attempt > 1 ? '重试一次…' : '准备生成'
      }));

      let response: Result<ImageGenerateResult> | null = null;
      try {
        response = await runExclusive(async () => {
          if (assetRunTokenRef.current !== token) return null;
          const pending = projRef.current;
          if (!pending || (explicit ? explicit.stop || batchRef.current !== explicit ||
            repairRow(pending,target.id) !== repairRow(snapshot,target.id) : pending.readingPlan.paused)) return null;
          // A queued task/retry may have lost its scope while waiting for the provider.
          if (!fresh && snapshot.continuousArt === 'all' && pending.continuousArt !== 'all' &&
              !getReadingAssetQueue(pending,undefined,undefined,!!settingsRef.current && cgEnabled(settingsRef.current.imageProvider)).some(item => item.id === target.id && item.type === target.type)) return null;
          return window.inkscene.generateImage(snapshot, target, { requestId, fresh });
        });
      } catch (exception) {
        if (assetRunTokenRef.current !== token) return false;
        const message = errorMessage(exception);
        if (attempt < maxAttempts && isTransientGenerationError(message)) {
          attemptsRef.current.set(key, attempt);
          continue;
        }
        recordAssetFailure(key, label, message);
        return false;
      } finally {
        if (backgroundImageRequestRef.current === requestId) backgroundImageRequestRef.current = null;
      }

      if (!response) return false;
      if (assetRunTokenRef.current !== token) {
        if (response.ok) observeGenerated(projectId, response.data, false, '阅读队列版本已切换');
        return false;
      }
      const current = projRef.current;
      if (!current || current.id !== projectId) {
        if (response.ok) observeGenerated(projectId, response.data, false, '项目已切换');
        return false;
      }

      if (!response.ok) {
        const message = response.error || '图像生成失败';
        if (cloudRequest && /HTTP (401|402|403|404|429|5\d\d)|密钥|限流|余额|配额|请求超时|连接中断|图片下载失败|未收到可用图片|图片损坏|生图结果无法解析|不安全的云端|超过大小限制|API Key/.test(message)) {
          recordAssetFailure(key, label, message);
          pauseReadingPlan(true);
          setError(message + '。已暂停自动生成。');
          return false;
        }
        if (attempt < maxAttempts && isTransientGenerationError(message)) {
          attemptsRef.current.set(key, attempt);
          continue;
        }
        recordAssetFailure(key, label, message);
        return false;
      }

      const imageResult = response.data;
      if (imageResult.projectId !== projectId || imageResult.targetId !== target.id) {
        observeGenerated(projectId, imageResult, false, '返回的项目或素材不匹配');
        recordAssetFailure(key, label, '生成结果目标与当前请求不一致，已丢弃；请重试。');
        return false;
      }
      if (imageResult.contextToken !== contextToken) {
        observeGenerated(projectId, imageResult, false, '风格、设计、场景或基准版本已变化');
        recordAssetFailure(key, label, '生成期间风格、设计、场景或基准已变化，结果已丢弃；请重试。');
        return false;
      }
      if (target.type === 'character') {
        const expectedKind = inferTargetKind(target);
        if (response.data.kind !== expectedKind) {
          observeGenerated(projectId, imageResult, false, '素材类型不匹配');
          recordAssetFailure(key, label, '生成结果类型与请求不一致，已丢弃；请重试。');
          return false;
        }
        if (target.expression && response.data.expression !== target.expression) {
          observeGenerated(projectId, imageResult, false, '素材表情不匹配');
          recordAssetFailure(key, label, '生成结果表情与请求不一致，已丢弃；请重试。');
          return false;
        }
        if (target.pose && response.data.pose !== target.pose) {
          observeGenerated(projectId, imageResult, false, '素材姿态不匹配');
          recordAssetFailure(key, label, '生成结果姿态与请求不一致，已丢弃；请重试。');
          return false;
        }
      }

      try {
        if (explicit && (batchRef.current !== explicit || repairRow(snapshot,target.id) !== repairRow(current,target.id)))
          throw new Error('素材在生成期间已变更。');
        const accepted = explicit ? acceptRepairImage(current,explicit.plan,response.data)
          : acceptReadingAssetForPlan(current,target,response.data);
        commitProject(explicit ? {...accepted,repairJob:repairRecord(accepted,explicit)} : accepted);
        observeGenerated(projectId, imageResult, true, null);
        failedKeysRef.current.delete(key);
        attemptsRef.current.delete(key);
        setAssetState(previous => ({
          ...previous,
          succeeded: previous.succeeded + (response.data.backgroundOutcome === 'reused' ||
            response.data.backgroundOutcome === 'joined' || response.data.reusedFromSceneId ? 0 : 1),
          currentLabel: '',
          phase: ''
        }));
        return true;
      } catch (exception) {
        observeGenerated(projectId, imageResult, false, '现有阅读计划拒绝采用返回素材');
        recordAssetFailure(key, label, errorMessage(exception));
        return false;
      }
    }
    return false;
  };

  // Share the provider gate with image generation and analysis, even with images disabled.
  const pendingRepairs = (book: Project) => {
    if (!textServiceConfigured(settingsRef.current, keyStatusRef.current, IS_BROWSER) ||
        failedKeysRef.current.has('prompt-service')) return [];
    return [...portraitRepairs(book), ...sceneRepairs(book)]
      .filter(item => !failedKeysRef.current.has('repair:' + item.id))
      .sort((a, b) => {
        const distance = (item: typeof a) => Math.abs(book.readingProgress.paragraphIdx -
          ('visualDesign' in item ? (item.baseAppearanceBefore ?? 1) - 1 : item.paragraphStartIdx));
        return distance(a) - distance(b);
      });
  };

  const repairPrompt = async (snapshot: Project, token: number, [row, ...others]: ReturnType<typeof pendingRepairs>) => {
    const { id } = row;
    const portrait = 'visualDesign' in row;
    const name = portrait ? row.name : row.location || row.closeupFocus || row.summary || id;
    const zone = portrait ? 'portrait' : row.type === 'background' ? 'environment' : 'illustration';
    const currentTarget = () => {
      const live = projRef.current;
      return assetRunTokenRef.current === token && live?.id === snapshot.id && live.novel === snapshot.novel &&
        live.visualStyle === snapshot.visualStyle && (portrait ? live.characters.includes(row)
          : live.scenes.includes(row) && live.characters === snapshot.characters) &&
        live.storyState?.identities === snapshot.storyState?.identities && live.worldBible === snapshot.worldBible &&
        live.readingPlan.approvedAt === snapshot.readingPlan.approvedAt ? live : null;
    };
    setAssetState(previous => ({ ...previous, running: true, zone, currentId: id,
      currentLabel: name + (others.length ? '，后续还有 ' + others.length + ' 项' : ''), phase: '自动生成并核对提示词' }));
    try {
      await runExclusive(async () => {
        const live = currentTarget();
        if (!live || live.readingPlan.paused || editOnlyRef.current || !pendingRepairs(live).includes(row)) return;
        // A pause finishes the current request. A switch, cancellation or concurrent edit discards its result.
        if (portrait) {
          const response = await window.inkscene.retryCharacterPrompt(live, id);
          const current = currentTarget();
          if (!current) return;
          if (!response.ok) throw new Error(response.error);
          if (response.data.proposal.characterId !== id) throw new Error('返回的立绘角色不匹配。');
          commitProject(applyPortraitRepair(current, response.data));
        } else {
          const response = await window.inkscene.retryScenePrompt(live, id, true);
          const current = currentTarget();
          if (!current) return;
          if (!response.ok) throw new Error(response.error);
          if (response.data.scene.id !== id) throw new Error('返回的画面不匹配。');
          commitProject(applySceneRepair(current, response.data));
        }
      });
    } catch (error) {
      if (!currentTarget()) return;
      const message = errorMessage(error);
      const blocked = /401|403|404|429|密钥|限流|连接失败|fetch failed|ECONNREFUSED/i.test(message);
      recordAssetFailure(blocked ? 'prompt-service' : 'repair:' + id, name + ' · 提示词', message);
    }
  };

  function finishRepair() {
    const run = batchRef.current;
    const current = projRef.current;
    if (!run || !current || run.plan.project.id !== current.id) return;
    batchRef.current = null;
    setBatch(null);
    const record = repairRecord(current,run,true);
    const left = record.remaining.length;
    const reviewed = current.scenes.filter(s=>run.plan.ids.has(s.id) && s.promptStatus==='approved' && s.prompt.trim()).length;
    const extra=record.extraBackgrounds?.length ?? 0;
    const reviewLeft=record.reviewRemaining?.length ?? 0;
    const reviewNote=reviewLeft ? ' · 还有 '+reviewLeft+' 处场景未复核' :
      run.unresolved ? ' · '+run.unresolved+' 处地点证据不足，已跳过' : '';
    const report = run.plan.promptsOnly ? (run.stop?'已停止':'提示词处理结束') + ' · 已核对 ' + reviewed + '/' +
      run.plan.ids.size + ' 张，未提交图片。自动作画已暂停，可从一键修复继续。' : (run.stop ? '修复已停止' : '修复结束') + ' · 已补齐 ' +
      (run.plan.ids.size - left) + ' 张，剩余 ' + left + ' 张' + (left ? '。打开一键修复可查看原因并续修。' : '。');
    const message=report+reviewNote+(extra?' · 新发现 '+extra+' 处背景，确认后才会补图。':'')+
      (run.failures.has('scene-review') ? spoilerEnabled(current) ? ' · 场景复核未完成' : ' · '+run.failures.get('scene-review') : '');
    setRepairReport(message);
    setNotice({text:message});
    editOnlyRef.current = run.editOnly;
    assetRunningRef.current = false;
    assetKickAgainRef.current = false;
    setAssetState(s=>({...s,running:false,currentLabel:'',phase:''}));
    const pause = extra>0 || reviewLeft>0 || run.plan.promptsOnly || run.paused || run.stop || !run.plan.valid || left > 0;
    commitProject({...setReadingPausedFromPlan(current,pause),repairJob:record});
  }

  function startRepair(source: Project, plan: RepairPlan) {
    if (batchRef.current || assetRunningRef.current || busyRef.current || prepBusyRef.current || (!plan.ids.size && !plan.fixTimeline && !plan.smart?.reviewIds.length)) return;
    if (source !== projRef.current || plan.project.id !== source.id || source.readingMode === 'text') {
      setError('作品已变化，请重新扫描。'); return;
    }
    if (!plan.ids.size && plan.fixTimeline && !plan.smart?.reviewIds.length) {
      const fixed = repairTimeline(source, plan.start, plan.end);
      commitProject({ ...fixed, updatedAt: new Date().toISOString() });
      setRepairReport('已在本地恢复 ' + plan.timeline.fixes + ' 处场景关联，原图和进度已保留。');
      return;
    }
    const run: Batch = { plan, paused:source.readingPlan.paused, editOnly:editOnlyRef.current, stop:false,
      failures:new Map(), stage:'扫描完成' };
    const token = ++assetRunTokenRef.current;
    batchRef.current = run;
    assetRunningRef.current = true;
    editOnlyRef.current = true;
    setBatch(run);
    setRepairReport('');
    const related = (key:string) => key === 'prompt-service' || plan.ids.has(key.startsWith('repair:') ? key.slice(7) : key.split(':')[2]);
    for (const key of failedKeysRef.current) if (related(key)) {
      failedKeysRef.current.delete(key);
      attemptsRef.current.delete(key);
    }
    setAssetState(s=>({...s,running:true,failures:s.failures.filter(item=>!related(item.key))}));
    const current = () => batchRef.current === run && token === assetRunTokenRef.current ? projRef.current : null;
    const commit = (book: Project) => {
      if (current()) commitProject({...book,repairJob:repairRecord(book,run)});
    };
    commit(plan.project);
    void executeRepair(run,{
      current,commit,exclusive:runExclusive,
      progress(stage) {
        run.stage = stage;
        setBatch({...run});
        setAssetState(s=>({...s,phase:stage,currentLabel:'一键修复'}));
      },
      image:target=>generateReadingAsset(target,token,source.id,
        target.type === 'character' ? 'portrait' : 'backlog')
    }).catch(e=>{
      if (current()) setError(errorMessage(e));
    }).finally(()=>{ if (batchRef.current === run) finishRepair(); });
  }

  function stopRepair() {
    const run = batchRef.current;
    if (!run) return;
    run.stop = true;
    run.paused = true;
    setBatch({...run});
    pauseReadingPlan(true);
  }

  const runAssetDrive = async () => {
    if (assetRunningRef.current) {
      assetKickAgainRef.current = true;
      return;
    }

    const initial = projRef.current;
    if (!initial || !safeHasApprovedReadingPlan(initial)) return;
    const initialPlan = readReadingPlan(initial);
    if (initialPlan.paused) return;
    if (prepBusyRef.current) return;

    const projectId = initial.id;
    const token = ++assetRunTokenRef.current;
    let attemptedImage = false;
    let lastWasRepair = false;
    assetRunningRef.current = true;
    setAssetState(previous => ({ ...previous, running: true, phase: '' }));

    try {
      while (assetRunTokenRef.current === token) {
        const current = projRef.current;
        if (!current || current.id !== projectId) break;
        if (!safeHasApprovedReadingPlan(current)) break;
        const plan = readReadingPlan(current);
        if (plan.paused) break;

        if (prepBusyRef.current) break;
        if (editOnlyRef.current) break;
        const repairs = pendingRepairs(current);
        const provider = settingsRef.current?.imageProvider;
        if (!provider?.enabled && !repairs.length) break;
        const reused = provider?.enabled ? adoptReusableReadingBackgrounds(current, backgroundProfileFingerprint(provider))
          : { project: current, hits: 0 };
        if (reused.hits) {
          commitProject(reused.project);
          const session = qualitySession.current;
          if (session?.projectId === current.id) {
            session.observations.assetReuses = (session.observations.assetReuses ?? 0) + reused.hits;
          }
          continue;
        }

        const redraw = [...redrawTasksRef.current.entries()].find(([key, target]) => {
          if (failedKeysRef.current.has(key) || key !== safeTaskKey(current, target) ||
              !imageTargetServiceConfigured(target, settingsRef.current, keyStatusRef.current, IS_BROWSER)) return false;
          if (target.type === 'scene') return true;
          const character = current.characters.find(item => item.id === target.id);
          return !!character && hasReadingCharacterApproval(current, character);
        });

        const textDue = shouldAutoPrepare(current, plan);
        let choice: ReturnType<typeof nextReadingImage>;
        try {
          const schedule = getReadingAssetSchedule(current,undefined,undefined,'reading',provider && cgEnabled(provider));
          if (provider?.enabled) choice = nextReadingImage(current, schedule, textDue, attemptedImage, redraw,
            candidate => imageTargetServiceConfigured(candidate, settingsRef.current, keyStatusRef.current, IS_BROWSER) &&
              (!failedKeysRef.current.size || !failedKeysRef.current.has(safeTaskKey(current, candidate))),
            candidate => !!priorityKeys.current.size && priorityKeys.current.has(safeTaskKey(current, candidate)));
        } catch (exception) {
          setError(`无法计算阅读画面队列：${errorMessage(exception)}`);
          break;
        }
        // A visible image or a jump beyond prepared text goes first. Otherwise
        // alternate prompts with images so a long book cannot starve either queue.
        if (repairs.length && choice?.zone !== 'current' && choice?.zone !== 'manual' &&
            !(textDue && current.readingProgress.paragraphIdx >= plan.endIdx) &&
            (!lastWasRepair || (!choice && !textDue))) {
          await repairPrompt(current, token, repairs);
          lastWasRepair = true;
          continue;
        }
        if (textDue && !choice) {
          autoPrepIdxRef.current = `${projectId}:${plan.endIdx}:${current.readingProgress.paragraphIdx}`;
          void startPreparation({ automatic: true, fromDrive: true });
          break;
        }
        if (!choice) break;
        const { target, zone, redraw: activeRedraw } = choice;
        lastWasRepair = false;
        attemptedImage = true;
        const accepted = await generateReadingAsset(target, token, projectId, zone, !!activeRedraw);
        if (assetRunTokenRef.current !== token) break;
        priorityKeys.current.delete(safeTaskKey(current, target));
        if (accepted && activeRedraw) redrawTasksRef.current.delete(activeRedraw[0]);
        if (!accepted) continue;
      }
    } finally {
      if (assetRunTokenRef.current === token) {
        assetRunningRef.current = false;
        setAssetState(previous => ({ ...previous, running: false, currentLabel: '', phase: '', zone: undefined }));
        if (assetKickAgainRef.current) {
          assetKickAgainRef.current = false;
          queueMicrotask(() => kickSchedulerRef.current());
        }
      }
    }
  };

  const kickScheduler = () => {
    if (IS_BROWSER || editOnlyRef.current || batchRef.current) return;
    if (assetRunningRef.current) {
      assetKickAgainRef.current = true;
      return;
    }
    if (prepBusyRef.current) return;
    const current = projRef.current;
    if (!current || !safeHasApprovedReadingPlan(current)) return;
    const plan = readReadingPlan(current);
    if (plan.paused || current.readingMode === 'text') return;
    const enrolled = enrollVerifiedPortraits(current);
    if (enrolled !== current) commitProject(enrolled);
    if (!settingsRef.current?.imageProvider.enabled && !pendingRepairs(enrolled).length) return;
    void runAssetDrive();
  };
  kickSchedulerRef.current = kickScheduler;

  function navigateWorkspace(destination: PageKey) {
    setFocusStyle(false);
    setPage(destination);
  }

  function openWorkspaceEditor(destination: 'characters' | 'scenes', id?: string) {

    setEditorId(id);
    setPage(destination);
  }

  function openStyle() {
    setFocusStyle(true);
    setPage('reading');
  }

  const openWorkspaceReader = openReaderRoute;

  // ---- plan consent actions ----
  const confirmReadingPlan = (autoContinue: boolean) => {
    if (IS_BROWSER) {
      setError('浏览器预览模式不支持确认阅读计划。');
      return;
    }
    const snapshot = projRef.current;
    if (!snapshot) return;
    if (prepBusyRef.current) {
      setError('阅读准备仍在进行，请完成或取消后再确认。');
      return;
    }
    if (!isPlanPrepared(readReadingPlan(snapshot))) {
      setError('尚未准备阅读窗口，请先生成阅读计划。');
      return;
    }
    try {
      const producing = snapshot.readingMode === 'production';
      if (producing && !wholePlan(snapshot)) throw new Error('请先完成全文分析。');
      const approved = approveReadingPlan(setReadingPausedFromPlan(snapshot, false), producing ? false : autoContinue);
      editOnlyRef.current = false;
      prepAutoBlockedRef.current = false;
      autoPrepIdxRef.current = null;
      commitProject(approved);
      if (producing) {
        queueMicrotask(() => kickSchedulerRef.current());
        return;
      }
      setPreparation(previous => ({ ...previous, error: null }));
      const engine = readerEngineOf(settingsRef.current);
      if (engine === 'live' && projRef.current) {
        // 确认即按默认引擎打开：实时阅读缺失时回退经典阅读器。
        void startLiveReader(projRef.current);
      } else {
        setPage('reader');
      }
      queueMicrotask(() => {
        triggerAutoPreparation();
        kickSchedulerRef.current();
      });
    } catch (exception) {
      setError(errorMessage(exception));
    }
  };

  const setAutoContinue = (value: boolean) => {
    const snapshot = projRef.current;
    if (!snapshot) return;
    if (!safeHasApprovedReadingPlan(snapshot)) {
      setError('当前阅读计划已失效或尚未确认；请先在作品编辑页重新确认。');
      return;
    }
    // 关闭自动续读时，已经发出的自动准备请求也应立即停止，避免继续无谓地请求文本模型。
    if (!value && prepBusyRef.current && prepCurrentRef.current?.automatic) {
      cancelPreparation();
      setPreparation(previous => ({ ...previous, running: false, requestId: null, error: null }));
    }
    if (value) {
      // 显式重新开启自动续读：允许按当前位置重新评估，而不是被旧的“已处理”标记挡住。
      autoPrepIdxRef.current = null;
      prepAutoBlockedRef.current = false;
    }
    try {
      commitProject({ ...snapshot, readingPlan: { ...snapshot.readingPlan, autoContinue: value } });
      if (value) queueMicrotask(() => triggerAutoPreparation());
      else queueMicrotask(() => kickSchedulerRef.current());
    } catch (exception) {
      setError(errorMessage(exception));
    }
  };

  const pauseReadingPlan = (paused: boolean) => {
    if (paused && batchRef.current) { batchRef.current.stop = true; batchRef.current.paused = true; }
    const snapshot = projRef.current;
    if (!snapshot) return;
    try {
      if (paused && prepBusyRef.current && prepCurrentRef.current?.automatic) {
        cancelPreparation();
        setPreparation(previous => ({ ...previous, running: false, requestId: null, error: null }));
      }
      commitProject(setReadingPausedFromPlan(snapshot, paused));
      if (!paused) {
        editOnlyRef.current = false;
        // 用户显式继续：允许重新评估当前位置，包括此前被打断/失败的一次自动准备。
        prepAutoBlockedRef.current = false;
        autoPrepIdxRef.current = null;
        queueMicrotask(() => {
          triggerAutoPreparation();
          kickSchedulerRef.current();
        });
      }
    } catch (exception) {
      setError(errorMessage(exception));
    }
  };

  // Promote only eligible missing assets. The scheduler rechecks consent and versions each turn.
  const prioritizeAssets = (ids: string[]) => {
    const current = projRef.current;
    if (!current || !safeHasApprovedReadingPlan(current) || readReadingPlan(current).paused) return;
    const selected = new Set(ids);
    const keys = getReadingAssetQueue(current,undefined,undefined,!!settingsRef.current && cgEnabled(settingsRef.current.imageProvider))
      .filter(t => selected.has(t.id) && (!assetState.running || t.id !== assetState.currentId) &&
        imageTargetServiceConfigured(t, settingsRef.current, keyStatusRef.current, IS_BROWSER))
      .map(t => safeTaskKey(current, t));
    if (!keys.length || !window.confirm('优先生成 ' + keys.length + ' 张画面？将继续执行已确认的自动生成计划，可能产生费用。')) return;
    priorityKeys.current = new Set(keys);
    for (const key of keys) {
      failedKeysRef.current.delete(key);
      attemptsRef.current.delete(key);
    }
    setAssetState(prev => ({ ...prev, failures: prev.failures.filter(item => !keys.includes(item.key)) }));
    editOnlyRef.current = false;
    kickSchedulerRef.current();
  };

  const retryFailedAssets = () => {
    editOnlyRef.current = false;
    failedKeysRef.current.clear();
    attemptsRef.current.clear();
    setAssetState(previous => ({ ...previous, failures: [] }));
    queueMicrotask(() => kickSchedulerRef.current());
  };

  const redrawCurrentAsset = (target: ImageTarget, deferWhenPaused = false) => {
    const current = projRef.current;
    if (!current || !safeHasApprovedReadingPlan(current) || (!deferWhenPaused && readReadingPlan(current).paused)) return;
    const plan = readReadingPlan(current);
    const covered = target.type === 'scene' ? plan.sceneVersions[target.id] : plan.designVersions[target.id];
    if (covered === undefined) {
      setError('这段内容还在准备，请稍后再重画。');
      return;
    }
    const key = safeTaskKey(current, target);
    redrawTasksRef.current.set(key, target);
    failedKeysRef.current.delete(key);
    attemptsRef.current.delete(key);
    setAssetState(previous => ({ ...previous, failures: previous.failures.filter(item => item.key !== key) }));
    kickSchedulerRef.current();
  };

  const optimizePortrait = async (target: PortraitCutoutTarget) => {
    if (IS_BROWSER) {
      setError('浏览器预览模式不支持本地抠像，请使用桌面版。');
      return;
    }
    if (portraitOptimizationRef.current) return;
    const snapshot = projRef.current;
    if (!snapshot) return;
    portraitOptimizationRef.current = true;
    setPortraitOptimization({ running: true, error: null });
    try {
      // Reader targets also carry the display asset; only these four fields
      // belong to the strict IPC target schema, so whitelist before invoking.
      const ipcTarget: PortraitCutoutTarget = {
        characterId: target.characterId,
        kind: target.kind,
        slot: target.slot,
        sourceFingerprint: target.sourceFingerprint
      };
      const result = await window.inkscene.optimizePortrait(snapshot, ipcTarget);
      if (!result.ok) throw new Error(result.error);
      const current = projRef.current;
      if (!current) throw new Error('项目已关闭，抠像结果未应用。');
      // 纯函数重新校验项目/角色/槽位/原始图指纹；异步完成后的陈旧结果不会覆盖新立绘。
      commitProject(applyPortraitCutoutResult(current, result.data));
      setPortraitOptimization({ running: false, error: null });
    } catch (exception) {
      const message = errorMessage(exception);
      setPortraitOptimization({
        running: false,
        error: message === '请求已取消'
          ? '已取消本地抠像，原始立绘与已有显示副本保持不变。'
          : `${message} 原始立绘保持不变。`
      });
    } finally {
      portraitOptimizationRef.current = false;
    }
  };

  const cancelPortraitOptimization = () => {
    if (!portraitOptimizationRef.current) return;
    void window.inkscene.cancelPortraitOptimization();
  };

  // ---- scheduler effects ----
  useEffect(() => {
    if (!project || IS_BROWSER || editOnlyRef.current) return;
    const plan = readReadingPlan(project);
    if (!planApproved) return;
    if (plan.paused || !plan.autoContinue) return;
    if (!textServiceConfigured(settingsRef.current, keyStatusRef.current, IS_BROWSER)) return;
    triggerAutoPreparation();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.id, project?.readingProgress.paragraphIdx, planApproved, settings?.textProvider.model, keyStatus.text]);

  useEffect(() => {
    if (!project || IS_BROWSER || editOnlyRef.current) return;
    const previous = prevApprovedRef.current;
    if (previous && !planApproved) {
      if (batchRef.current) { batchRef.current.stop = true; finishRepair(); }
      assetRunTokenRef.current += 1;
      assetRunningRef.current = false;
      priorityKeys.current.clear();
      redrawTasksRef.current.clear();
      assetKickAgainRef.current = false;
      setAssetState(state => ({ ...state, running: false, currentLabel: '', phase: '' }));
      void window.inkscene.cancelRequests();
    }
    prevApprovedRef.current = planApproved;
    if (!planApproved) return;
    const plan = readReadingPlan(project);
    if (plan.paused) return;
    queueMicrotask(() => kickSchedulerRef.current());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    project?.id,
    project?.novel,
    project?.dialogueLines,
    project?.readingProgress.paragraphIdx,
    planApproved,
    project ? readReadingPlan(project).paused : false,
    project ? readReadingPlan(project).endIdx : 0,
    settings?.imageProvider.enabled,
    textConfigured, settings?.textProvider.model, settings?.textProvider.baseUrl,
    keyStatus.image
  ]);

  // ---- visual style actions ----
  const updateStyle = (patch: Partial<VisualStyle>) => {
    updateProject(current => updateVisualStyle(current, patch));
  };

  const approveStyle = () => {
    updateProject(current => approveVisualStyle(current));
  };

  const proposeStyle = async () => {
    const snapshot = projRef.current;
    if (!snapshot) return;
    if (IS_BROWSER) {
      setError('浏览器预览模式不支持调用文本模型。请使用桌面版。');
      return;
    }
    const sourceVersion = snapshot.visualStyle.version;
    const result = await runBusy('AI 归纳全书风格', () => window.inkscene.proposeVisualStyle(snapshot));
    if (!result?.ok) return;
    const current = projRef.current;
    if (!current || current.id !== snapshot.id) {
      setError('项目已切换，AI 风格提案已丢弃。');
      return;
    }
    if (result.data.projectId !== snapshot.id || result.data.sourceVersion !== sourceVersion
      || current.visualStyle.version !== sourceVersion) {
      setError('AI 生成期间项目或全书风格已被修改，提案已作废。请重新发起。');
      return;
    }
    const reviewed = current.visualStyle.status === 'approved' || current.visualStyle.status === 'edited';
    if (reviewed && !window.confirm('当前风格已有审核内容。应用 AI 提案会替换现有字段并撤销批准，是否继续？')) return;
    try {
      commitProject(applyStyleProposal(current, result.data));
    } catch (exception) {
      setError(errorMessage(exception));
    }
  };

  // ---- character design actions ----
  const updateDesign = (id: string, patch: Partial<VisualDesign>) => {
    updateProject(current => updateCharacterDesign(current, id, patch));
  };

  function clearArtTasks(ids: string[]) {
    const related = (key: string) => ids.some(id => key.includes(':' + id + ':'));
    for (const key of failedKeysRef.current) if (related(key)) failedKeysRef.current.delete(key);
    for (const key of attemptsRef.current.keys()) if (related(key)) attemptsRef.current.delete(key);
    for (const [key, target] of redrawTasksRef.current) if (ids.includes(target.id)) redrawTasksRef.current.delete(key);
    setAssetState(state => ({ ...state, failures: state.failures.filter(row => !related(row.key)) }));
  }

  const mergeCharacters = async (choice: MergeChoice) => {
    const source = projRef.current;
    if (!source || busyRef.current || prepBusyRef.current) throw new Error('正在处理其他任务，请稍后重试。');
    if (batchRef.current) throw new Error('请先等待当前修复完成或停止修复。');
    const result = await runBusy('正在合并角色', async () => IS_BROWSER
      ? { ok: true as const, data: mergeSelectedCharacters(source, choice) }
      : window.inkscene.mergeCharacters(source, choice), false);
    if (!result?.ok) throw new Error(result && !result.ok ? result.error : '合并已取消。');
    const latest = projRef.current;
    if (!latest || source.novel !== latest.novel || source.characters !== latest.characters ||
        source.scenes !== latest.scenes || source.storyState !== latest.storyState ||
        source.worldBible !== latest.worldBible || source.readingPlan !== latest.readingPlan ||
        source.visualStyle !== latest.visualStyle || source.dialogueLines !== latest.dialogueLines)
      throw new Error('合并期间作品发生变化，请核对后重新提交。');
    commitProject({ ...result.data, novel: latest.novel, readingProgress: latest.readingProgress });
    setNotice({ text: '已将 ' + choice.ids.length + ' 个角色合并为「' + choice.name.trim() + '」' });
    if (assetStateRef.current.running && choice.ids.includes(assetStateRef.current.currentId ?? '')) {
      assetRunTokenRef.current++;
      assetRunningRef.current = false;
      setAssetState(state => ({ ...state, running: false, currentLabel: '', currentId: undefined, phase: '' }));
      if (!IS_BROWSER) void window.inkscene.cancelRequests();
    }
    clearArtTasks(choice.ids);
    queueMicrotask(() => kickSchedulerRef.current());
    return true;
  };

  const approveDesign = (id: string) => {
    updateProject(current => approveCharacterDesign(current, id));
  };

  const retryPromptBatch = () => {
    if (updateProject(book => requeueScenes(requeuePortraits(book)))) queueMicrotask(() => kickSchedulerRef.current());
  };

  const approveDeferredDesign = (id: string) => {
    const applied = updateProject(current => approveReadingCharacter(current, id));
    if (applied) editOnlyRef.current = false;
    const current = projRef.current;
    const character = current?.characters.find(item => item.id === id);
    if (applied && current && character && !resolveApprovedBase(current, character)) {
      redrawCurrentAsset({ type: 'character', id, kind: 'base' }, true);
    }
  };

  const retryCharacterPrompt = async (id: string): Promise<boolean> => {
    const snapshot = projRef.current;
    const character = snapshot?.characters.find(item => item.id === id);
    if (!snapshot || !character) throw new Error('找不到这个角色。');
    if (assetStateRef.current.running && assetStateRef.current.zone === 'portrait' &&
        assetStateRef.current.currentId === id) throw new Error('这个角色的立绘提示词正在自动修复。');
    if (IS_BROWSER) throw new Error('请在桌面应用中生成提示词。');
    if (busyRef.current || prepBusyRef.current) throw new Error('正在处理其他任务，请稍后重试。');
    if (!character.visualDesign.pendingPortraitReview && characterPortraitDescription(character.visualDesign) &&
        !window.confirm(`重新生成成功后会替换「${character.name}」的立绘提示词。修改后的设计需要重新确认。继续吗？`)) return false;
    const result = await runBusy(`重新生成 ${character.name} 的立绘提示词`, async () => ({
      response: await window.inkscene.retryCharacterPrompt(snapshot, id).catch(error =>
        ({ ok: false as const, error: errorMessage(error) }))
    }));
    if (!result) throw new Error('本次请求已中断，请重试。');
    if (!result.response.ok) throw new Error(result.response.error);
    const current = projRef.current;
    const draft = result.response.data;
    if (!current || current.id !== snapshot.id || current.novel !== snapshot.novel ||
        current.visualStyle !== snapshot.visualStyle || current.characters.find(item => item.id === id) !== character ||
        current.storyState?.identities !== snapshot.storyState?.identities || draft.proposal.characterId !== id) {
      throw new Error('项目、原文依据或角色设计已变更，请按当前内容重新生成。');
    }
    const next = portraitRepairs(current).includes(character) && !current.readingPlan.paused && !editOnlyRef.current
      ? applyPortraitRepair(current, draft) : applyCharacterPromptRetry(current, draft);
    commitProject(character.basePortrait
      ? saveArtDraft(current, { type: 'character', id, kind: 'base' }, characterPortraitDescription(
        next.characters.find(item => item.id === id)!.visualDesign))
      : next);
    if (character.visualDesign.pendingPortraitReview) queueMicrotask(() => kickSchedulerRef.current());
    return true;
  };

  // ---- manual image generation ----
  const generateAsset = async (target: ImageTarget, label: string) => {
    const snapshot = projRef.current;
    if (!snapshot) return;
    if (IS_BROWSER) {
      setError('浏览器预览模式不支持 AI 图片生成。');
      return;
    }
    if (!settings?.imageProvider.enabled) {
      setError('图像生成未启用。请到“设置”勾选“启用图像生成”。');
      return;
    }
    let contextToken: string;
    try {
      contextToken = getGenerationContext(snapshot, target);
    } catch (exception) {
      setError(errorMessage(exception));
      return;
    }
    // 手动作画/重画是显式请求：跳过同环境复用，始终要求全新生成图。
    const result = await runImageBusy(label, requestId => window.inkscene.generateImage(snapshot, target, { requestId, fresh: true }));
    if (!result?.ok) return;
    const current = projRef.current;
    if (!current || current.id !== snapshot.id) {
      setError('项目已切换，生成结果已丢弃。');
      return;
    }
    if (result.data.contextToken !== contextToken) {
      setError('生成期间风格、设计、基准或参考图已变更，结果已丢弃。请重新生成。');
      return;
    }
    if (result.data.projectId !== snapshot.id || result.data.targetId !== target.id) {
      setError('生成结果目标与当前请求不一致，结果已丢弃。');
      return;
    }
    if (target.type === 'character') {
      const expectedKind = inferTargetKind(target);
      if (result.data.kind !== expectedKind) {
        setError('生成结果类型与请求不一致，结果已丢弃。');
        return;
      }
      if (target.expression && result.data.expression !== target.expression) {
        setError('生成结果表情与请求不一致，结果已丢弃。');
        return;
      }
      if (target.pose && result.data.pose !== target.pose) {
        setError('生成结果姿态与请求不一致，结果已丢弃。');
        return;
      }
    }
    try {
      commitProject(applyGeneratedAsset(current, target, result.data));
    } catch (exception) {
      setError(errorMessage(exception));
    }
  };

  // ---- asset import / confirm ----
  const importCharacterAsset = async (id: string, kind: AssetKindName, slot?: string) => {
    const snapshot = projRef.current;
    if (!snapshot) return;
    if (IS_BROWSER) {
      setError('浏览器预览模式不支持本地图片选择。');
      return;
    }
    const result = await runBusy('选择图片', () => window.inkscene.pickImage());
    if (!result?.ok || !result.data) return;
    const current = projRef.current;
    if (!current || current.id !== snapshot.id) {
      setError('项目已切换，导入已取消。');
      return;
    }
    try {
      commitProject(attachImportedCharacterAsset(current, id, kind, result.data.dataUrl, slot));
    } catch (exception) {
      setError(errorMessage(exception));
    }
  };

  const confirmAsset = (id: string, kind: AssetKindName, slot?: string) => {
    const current = projRef.current;
    if (!current) return;
    updateProject(projectValue => confirmCharacterAsset(projectValue, id, kind, slot));
  };

  const updateReadingPose = (id: string, pose: 'base' | 'standing' | 'sitting' | 'turning') => {
    updateProject(current => ({
      ...current,
      characters: current.characters.map(character =>
        character.id === id ? { ...character, readingPose: pose } : character
      )
    }));
  };

  // ---- legacy character prompt actions (preserved for compatibility) ----
  const updateCharPrompt = (id: string, prompt: string) => {
    updateProject(current => ({
      ...current,
      characters: current.characters.map(character => character.id === id
        ? { ...character, prompt, promptStatus: 'edited' as CharacterPromptStatus, promptVersion: character.promptVersion + 1 }
        : character)
    }));
  };

  const setCharStatus = (id: string, status: CharacterPromptStatus) => {
    updateProject(current => ({
      ...current,
      characters: current.characters.map(character => character.id === id ? { ...character, promptStatus: status } : character)
    }));
  };

  // ---- scene actions ----
  const createEventCg = (index: number) => {
    const snapshot = projRef.current;
    const paragraph = snapshot?.novel.paragraphs[index];
    if (!snapshot || !paragraph) return null;
    const existing = snapshot.scenes.find(scene => scene.type === 'illustration' &&
      scene.paragraphStartIdx <= index && index < scene.paragraphEndIdx);
    if (existing) return existing.id;
    const id = `scene-${1 + Math.max(-1, ...snapshot.scenes.map(scene => Number(scene.id.slice(6))))}`;
    const scene = SceneSchema.parse({ id, type: 'illustration', summary: `剧情 CG · 段落 ${index + 1}`,
      paragraphStartIdx: index, paragraphEndIdx: index + 1,
      presentCharacters: snapshot.characters.filter(character => [character.name, ...character.aliases]
        .some(name => name.trim() && paragraph.text.includes(name.trim()))).map(character => character.id),
      evidenceRefs: [{ paragraphId: paragraph.id, quote: paragraph.text }] });
    return updateProject(project => ({ ...project, scenes: [...project.scenes, scene]
      .sort((a, b) => a.paragraphStartIdx - b.paragraphStartIdx) })) ? id : null;
  };

  const updateScenePrompt = (id: string, prompt: string) => {
    updateProject(current => ({
      ...current,
      scenes: current.scenes.map(scene => scene.id === id
        ? { ...scene, prompt, backgroundPromptOverride: true, promptStatus: 'edited' as ScenePromptStatus, promptVersion: scene.promptVersion + 1 }
        : scene)
    }));
  };

  const setSceneStatus = (id: string, status: ScenePromptStatus) => {
    const updated = updateProject(current => {
      if (status === 'approved') {
        const problem = getScenePromptBlockReason(current, id);
        if (problem) throw new Error(problem);
      }
      return {
        ...current,
        scenes: current.scenes.map(scene => scene.id === id ? { ...scene, promptStatus: status } : scene)
      };
    });
    if (updated && status === 'approved') {
      setAssetState(previous => ({
        ...previous,
        failures: previous.failures.filter(item => item.scenePromptId !== id)
      }));
    }
  };

  const setSceneLocation = (sceneId: string, donorId: string | null) => {
    updateProject(current => {
      const donor = donorId ? current.scenes.find(scene => scene.id === donorId) : undefined;
      const location = donor ? resolveBackgroundLocation(current, donor) : null;
      if (donorId && !location) throw new Error('所选场景没有可确认的地点。');
      return {
        ...current,
        scenes: current.scenes.map(scene => {
          if (scene.id !== sceneId) return scene;
          const name = location?.name || scene.locationCanonicalName || scene.location;
          if (!name.trim()) throw new Error('请先确认场景的地点名称。');
          return {
            ...scene,
            locationId: location?.id ?? `loc-manual-${scene.id}`,
            locationCanonicalName: name,
            locationAuthority: 'manual' as const,
            promptStatus: 'unreviewed' as const,
            promptVersion: scene.promptVersion + 1,
            imageArchive: scene.image ? [...scene.imageArchive, scene.image] : scene.imageArchive,
            image: null
          };
        })
      };
    });
  };

  const importSceneImage = async (id: string) => {
    const snapshot = projRef.current;
    if (!snapshot) return;
    if (IS_BROWSER) {
      setError('浏览器预览模式不支持本地图片选择。');
      return;
    }
    const result = await runBusy('选择图片', () => window.inkscene.pickImage());
    if (!result?.ok || !result.data) return;
    if (projRef.current?.id !== snapshot.id) {
      setError('项目已切换，导入已取消。');
      return;
    }
    const dataUrl = result.data.dataUrl;
    if (sceneAssetIssue(projRef.current, { dataUrl })) {
      setError('这张图已在当前项目标记异常，请选择其他图片。');
      return;
    }
    updateProject(current => ({
      ...current,
      scenes: current.scenes.map(scene => {
        if (scene.id !== id) return scene;
        const previous = scene.image;
        const imageArchive = previous
          ? (scene.imageArchive.some(item => item.meta?.id ? item.meta.id === previous.meta?.id : item.dataUrl === previous.dataUrl)
              ? scene.imageArchive
              : [previous, ...scene.imageArchive])
          : scene.imageArchive;
        return { ...scene, image: createGeneratedAsset(current, { type: 'scene', id }, dataUrl, '用户导入场景图'), imageArchive };
      })
    }));
  };

  // ---- reader actions ----
  const setParagraphIdx = (index: number, start?: number, finished = false, end?: number) => {
    const current = projRef.current;
    if (!current) return;
    const position = start ?? current.novel.paragraphs[index]?.start ?? 0;
    const next = { ...current, readingProgress: readingPosition(current, index, position, position, finished, undefined, end) };
    if (current.readingProgress.liveSourceStart !== undefined && samePosition(current,next)) return;
    commitProject(next);
    if (current.readingProgress.paragraphIdx !== index) queueMicrotask(() => {
      triggerAutoPreparation();
      kickSchedulerRef.current();
    });
  };

  // ---- settings actions ----
  const saveSettingsAndKeys = async (
    next: AppSettings,
    keys?: { text?: string; image?: string; clearText?: boolean; clearImage?: boolean }
  ) => {
    if (IS_BROWSER) {
      setError('请在桌面应用中保存模型配置。');
      return false;
    }
    const config = next.imageProvider;
    const previous = settingsRef.current?.imageProvider;
    if (isCloud(config.protocol) && config.enabled &&
        (previous?.protocol !== config.protocol || !previous.enabled || previous.cloudModel !== config.cloudModel || keys?.image)) {
      if (batchRef.current || assetRunningRef.current) {
        setError('请先暂停作画并等待当前任务结束，再切换云端服务。');
        return false;
      }
      if (project && planApproved && !readReadingPlan(project).paused &&
          !window.confirm('当前作品已开启自动作画。保存后，待生成的画面提示词会发送至' +
            CLOUDS[config.protocol].name + '，可能产生费用。确认继续吗？')) return false;
    }
    const result = await runBusy('保存设置', () => window.inkscene.saveSettings(next, keys));
    if (result?.ok) {
      setSettings(result.data.settings);
      const cleared = [keys?.clearText && '文本模型', keys?.clearImage && '图像服务'].filter(Boolean);
      setNotice({text:cleared.length ? '已清除' + cleared.join('和') + '密钥' : '设置已保存'});
      setSettingsDraft(null);
      setKeyDraft({});
      setKeyStatus(result.data.keyStatus);
      queueMicrotask(() => {
        triggerAutoPreparation();
        kickSchedulerRef.current();
      });
      return true;
    }
    return false;
  };

  const testConnection = async (kind: 'text' | 'image' | 'reference' | CloudProtocol = 'text') => {
    if (IS_BROWSER) {
      setError('浏览器预览模式不支持连接测试。');
      return;
    }
    if (isCloud(kind)) {
      const result = await runBusy('检查平台网络', () => window.inkscene.testConnection(kind));
      if (result?.ok) alert(CLOUDS[kind].name + '网关可达（' + result.data.latencyMs + ' ms）。未发送密钥和提示词，未验证模型权限或余额。');
      return;
    }
    const labels = {
      text: '测试文本连接',
      image: '测试图像连接',
      reference: '测试参考图编辑连接'
    } as const;
    const result = await runBusy(labels[kind], () => window.inkscene.testConnection(kind));
    if (result?.ok && result.data.networkOnly) {
      alert('已保存的图像服务网关可达。未发送提示词，未验证模型权限或余额。');
      return;
    }
    if (result && kind !== 'reference') setConnectionChecks(previous => ({ ...previous, [kind]: result.ok }));
    if (result?.ok) {
      const service = kind === 'image' ? '图像服务' : kind === 'reference' ? '参考图编辑服务' : '文本模型';
      setError(null);
      alert(`${service}连接成功，延迟 ${result.data.latencyMs}ms`);
    }
  };

  const importComfyWorkflow = async (): Promise<ImportedComfyWorkflow | null> => {
    if (IS_BROWSER) {
      setError('浏览器预览模式不支持导入本地工作流。');
      return null;
    }
    const result = await runBusy('导入 ComfyUI 工作流', () => window.inkscene.importComfyWorkflow());
    return result?.ok ? result.data : null;
  };

  const currentScene = useMemo(() => {
    if (!project) return null;
    const index = project.readingProgress.paragraphIdx;
    return resolvePresentationBackground(project, index).scene;
  }, [project]);
  const sceneVisits = useRef({ projectId: '', current: '', visited: new Set<string>(), revisits: 0 });
  useEffect(() => {
    const id = project?.id ?? '';
    if (sceneVisits.current.projectId !== id) {
      sceneVisits.current = { projectId: id, current: '', visited: new Set<string>(), revisits: 0 };
    }
    if (page !== 'reader' && !liveSessionRef.current) return;
    const sceneId = currentScene?.id ?? '';
    if (sceneVisits.current.current === sceneId) return;
    sceneVisits.current.current = sceneId;
    if (!sceneId) return;
    if (sceneVisits.current.visited.has(sceneId)) sceneVisits.current.revisits++;
    sceneVisits.current.visited.add(sceneId);
  }, [project?.id, currentScene?.id, page]);

  const currentDialogue = useMemo(() => {
    if (!project) return null;
    const paragraph = project.novel.paragraphs[project.readingProgress.paragraphIdx];
    if (!paragraph) return null;
    return project.dialogueLines.find(line => line.paragraphId === paragraph.id) || null;
  }, [project]);

  const selectedCharacters = useMemo(() => {
    if (!project || !isPlanPrepared(plan)) return [];
    return safeSelectReadingCharacters(project, plan.startIdx, plan.endIdx);
  }, [project, plan.startIdx, plan.endIdx]);

  const artActions: ArtActions = {
    cgEnabled:!!settings && cgEnabled(settings.imageProvider),
    updateShot: (scene,patch) => updateProject(current=>{
      if (!current.scenes.includes(scene) || scene.type!=='illustration') throw new Error('特写已更改，请重新打开。');
      return {...current,scenes:current.scenes.map(s=>s===scene ? {...s,...patch} : s)};
    }),
    setProtection: spoilerProtection => updateProject(current => ({ ...current, spoilerProtection })),
    editActor: !busy && !preparation.running && !assetState.running ? updateProject : undefined,
    removeIdle: assetState.running || preparation.running || busy || portraitOptimization.running ? undefined :
      selected => updateProject(current => removeIdlePortraits(current,selected)),
    frame: (sceneId, source, camera) => updateProject(current => {
      const scene = current.scenes.find(item => item.id === sceneId);
      if (scene?.type !== 'illustration' || scene.image?.dataUrl !== source)
        throw new Error('当前插画已更换，请重新打开取景。');
      const image = { ...scene.image, camera };
      return { ...current, scenes: current.scenes.map(item => item === scene ? { ...scene, image } : item) };
    }),
    cancel: handleCancel,
    manage: target => openWorkspaceEditor(target.type === 'character' ? 'characters' : 'scenes', target.id),
    importImage: target => target.type === 'character' ? void importCharacterAsset(target.id, 'base') : void importSceneImage(target.id),
    confirm: target => target.type === 'character' ? confirmAsset(target.id, 'base')
      : updateProject(current => confirmSceneAsset(current, target.id)),
    busy: busy || preparation.running,
    running: assetState.running && assetState.currentLabel ? assetState.currentId : undefined,
    failures: new Map(assetState.failures.map(item => [item.scenePromptId ?? (item.key.startsWith('repair:') ? item.key.slice(7) : item.key.split(':')[2]), item.error])),
    eligible: queuedArt,
    queued: editOnlyRef.current ? new Set() : queuedArt,
    save: (target, prompt) => updateProject(p => saveArtDraft(p, target, prompt)),
    generate: async (target, prompt, cgPhotoIds) => {
      const current = projRef.current;
      if (!current || busyRef.current || prepBusyRef.current) return null;
      if (!imageTargetServiceConfigured(target, settingsRef.current, keyStatusRef.current, IS_BROWSER))
        throw new Error('请先在桌面应用设置中启用并配置图片服务。');
      const snapshot = prepareArt(current, target, prompt);
      const scene = target.type==='scene' && snapshot.scenes.find(s=>s.id===target.id && s.type==='illustration');
      const refs = scene && artActions.cgEnabled ? cgPlan(snapshot,scene,cgPhotoIds).refs : null;
      const notice = refs ? (refs.length ? '将向火山方舟发送 '+refs.length+' 张参考图。' : '未选用可用参考图，将仅用文字生成。') : '';
      if (!window.confirm(notice+'确认使用此提示词生成一张新图片？可能产生图片服务费用，采用前不会替换原图。')) return null;
      const result = await runImageBusy('生成对比图片', requestId =>
        window.inkscene.generateImage(snapshot, target, { requestId, fresh: true, cgPhotoIds }));
      if (!result) return null;
      if (!result.ok) throw new Error(result.error);
      if (projRef.current?.id !== current.id) return null;
      const proposal = { original: artRecord(current, target), prompt, result: result.data };
      // Check the returned bytes, target and generation context before opening the comparison.
      adoptArt(projRef.current, target, proposal);
      return proposal;
    },
    adopt: (target, proposal) => {
      if (!projRef.current) return false;
      commitProject(adoptArt(projRef.current, target, proposal));
      setNotice({text:'已采用新图'});
      clearArtTasks([target.id]);
      return true;
    },
    restore: (target, image) => {
      if (!projRef.current) return false;
      commitProject(restoreArt(projRef.current, target, image));
      setNotice({text:'已恢复历史版本'});
      clearArtTasks([target.id]);
      return true;
    }
  };

  liveCommandRef.current = command => {
    if (command === 'return' || command === 'review') {
      if (liveSessionRef.current?.embedded) void leaveStage(command === 'return' ? 'library' : 'reading');
      else {
        if (command === 'return') void stopLiveReader();
        setPage('reading');
      }
      return;
    }
    if (command === 'refresh') {
      // 显式刷新请求允许发送当前项目，让素材清单与最新版本同步。
      sendLiveUpdate(true);
      return;
    }
    const action = liveCommandPlanAction(command);
    if (action === 'pause') pauseReadingPlan(true);
    else if (action === 'continue') pauseReadingPlan(false);
  };

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(()=>setNotice(null), 2600);
    return () => window.clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !e.isComposing) {
        e.preventDefault();
        if (!busy && !liveSessionRef.current?.embedded && !document.querySelector('dialog[open]')) setPanel('search');
      }
    };
    window.addEventListener('keydown',key);
    return () => window.removeEventListener('keydown',key);
  }, [busy]);
  // Redact display data only. The scheduler and per-item editor keep the real
  // targets, errors and generation context, including drafts on unopened cards.
  const protect = !!project && spoilerEnabled(project);
  const shownAssets = !protect ? assetState : { ...assetState, currentLabel: '',
    failures:assetState.failures.map((item,i)=>({...item,label:'素材 '+(i+1),error:'生成未完成，请在作品编辑中筛选生成失败项。'})) };
  const onBookshelf = page === 'library';
  const inLibrary = onBookshelf && !liveSession && !liveStopping;
  const lastPreview=useRef<Preview>();
  const rememberPreview=useCallback((frame:Preview)=>{lastPreview.current=frame},[]);
  const activeRecord=project && filePath
    ? recentProjects.find(entry=>entry.filePath.toLowerCase()===filePath.toLowerCase()) : null;
  const pinKey=isDemoProject(project)?'demo':activeRecord?.recoveryKey || activeRecord?.id || project?.instanceId || project?.id || '';
  useEffect(() => {
    void window.inkscene?.libraryTitleBar?.(true);
  }, [inLibrary, liveSession?.embedded]);
  useEffect(()=>{
    if (error && onBookshelf) document.querySelector<HTMLDialogElement>('.story-detail[open]')?.close();
  },[error,onBookshelf]);
  useEffect(() => { if (onBookshelf) void refreshBookshelf(); }, [onBookshelf, refreshBookshelf]);
  const orderedSeries=project?.series ? recentProjects.filter(b=>b.series?.id===project.series!.id).sort(bySeriesOrder) : [];
  const seriesIndex=orderedSeries.findIndex(b=>b.filePath===filePath);
  const following=seriesIndex>=0 ? orderedSeries[seriesIndex+1] : undefined;
  const activeBook = useMemo(()=>{
    if (!project || isDemoProject(project)) return null;
    const poster=inLibrary ? planShelfPreview(project).poster : null;
    const cover=poster && !sceneAssetIssue(project,poster) ? poster.dataUrl : undefined;
    return { ...summarizeBook(project), filePath, cover };
  },[project,filePath,inLibrary]);
  const [leaving,setLeaving] = useState<'library'|'reading'|null>(null);
  const leaveStage = async (to:'library'|'reading') => {
    if (leaving) return;
    setLeaving(to);
    await stopLiveReader();
    setLeaving(null);
    setPage(to);
  };
  const shelfTask = planApproved && !editOnlyRef.current ? taskStatus : preparation.running ? '正在分析正文' : assetState.running ? '正在生成画面'
    : preparation.error || assetState.failures.length ? '有任务需要处理'
    : plan.paused && project?.readingMode !== 'text' ? '生成已暂停' : undefined;
  const protocol = settings?.imageProvider.protocol;
  const providerLabel = protocol && isCloud(protocol) ? CLOUDS[protocol].name :
    protocol === 'comfyui' ? 'ComfyUI' : '图像服务';
  const connections = [
    { section:'text', label: '文本模型', configured: textConfigured, checked: connectionChecks.text },
    { section:'image', label: providerLabel, configured: imageConfigured, checked: connectionChecks.image }
  ] as const;

  const nextVolumeAction = following && !liveSession && (project?.readingProgress.finished || activeBook?.progress===100) &&
    <div className="series-line">本卷已读完<button className="btn btn-accent" disabled={busy}
      onClick={()=>void handleOpen(following.id)}>阅读下一卷 · {following.title}</button></div>;
  const fileActions = <>
    {page === 'novel-import' ? hasDraft && <span className="workspace-project-title" title="切换页面时保留，退出后丢弃">草稿未保存</span> : project && <div className="workspace-project">
      <span className="workspace-project-title" title={filePath ?? project.name}>{project.name}</span>
      {dirty && <span className="dirty-dot" title="未保存" aria-label="未保存" />}
    </div>}
    {(!onBookshelf || project) && <>
      <button className="btn" onClick={handleNew} disabled={busy}><FilePlus2 size={15}/>新建</button>
      <button className="btn" onClick={() => void handleOpen()} disabled={busy || IS_BROWSER}><FolderOpen size={15}/>打开</button>
      {page !== 'novel-import' && <>
        <button className="btn" onClick={() => handleSave(false)} disabled={!project || busy || IS_BROWSER}><Save size={15}/>保存</button>
        <button className="btn" onClick={() => handleSave(true)} title={liveSession ? "请先退出实时阅读，再另存为副本" : "保存为独立副本"} disabled={!project || busy || IS_BROWSER || !!liveSession || liveStopping}><CopyPlus size={15}/>另存为</button>
      </>}
    </>}
  </>;
  const workspaceTools = <>
    {busy && !['打开项目','保存项目','选择小说','载入任务恢复点'].includes(busyLabel) && <button className="btn btn-danger" onClick={handleCancel}>取消</button>}
    <button className="top-icon" title="快速查找 · Ctrl + K" aria-label="快速查找" onClick={()=>setPanel('search')} disabled={busy}><Search size={18}/></button>
    <button className="top-icon" aria-label="后台任务" title="后台任务" onClick={()=>setPanel('tasks')}>
      <Activity size={18}/><span>后台任务</span>
      {(assetState.running || preparation.running) && <i className="task-dot"/>}
      {!!(assetState.failures.length || preparation.error) && <b className="task-error">!</b>}
    </button>
    {inLibrary && <button className="top-icon" onClick={()=>navigateWorkspace('settings')} aria-label="设置" title="设置"><Settings2 size={18}/></button>}
  </>;

  return (
    <div className={'app workbench-shell glass-ui' + (inLibrary ? ' in-library' : ' in-workspace')}
      style={{'--glass-blur':appearance.look.blur+'px','--glass-density':appearance.look.density+'%'} as React.CSSProperties}>
      {!onBookshelf && !liveSession?.embedded && page!=='reader' &&
        <WorkspaceScenery key={protect?'protected':'all'} project={!protect && (page==='novel-import'||page==='settings') && lastPreview.current ? null : project}
          pinKey={pinKey} previous={lastPreview.current} onPreview={rememberPreview}/>}
      {(liveSession?.embedded || leaving) && project && <StoryStage project={project} pinKey={pinKey} session={liveSession} leaving={!!leaving} leave={leaveStage} paused={appearance.look.paused}/>}
      {storyDialog}
      {busy && onBookshelf && !storyDialog && !recoveryDialog && <div className="in-progress-book" role="status">{busyLabel}…</div>}
      {recoveryDialog}
      {chapterDialog}
      {notice && <div className="save-toast" role="status"><Check size={16}/>{notice.text}</div>}
      {panel === 'tasks' && <TaskDrawer book={project} taskStatus={taskStatus} approved={planApproved} paused={plan.paused || editOnlyRef.current}
        prep={preparation} queued={artActions.queued} assets={shownAssets} busy={busy} message={protect ? '正在分析正文' : preparationProgress?.message}
        close={()=>setPanel(null)} manage={()=>navigateWorkspace('reading')} pause={pauseReadingPlan}
        stop={cancelPreparation} retry={retryPreparation} retryArt={retryFailedAssets}>
        {!IS_BROWSER && !liveSession && !liveStopping && snapshots.length>0 &&
          <TaskRecovery entries={snapshots} books={recentProjects} disabled={busy}
            restore={key=>{setPanel(null);void restoreWork(key);}} forget={forgetWork}/>}
      </TaskDrawer>}
      {panel === 'search' && <QuickSearch close={()=>setPanel(null)} openBook={(id,edit)=>void handleOpen(id,edit)}
        chapters={!liveSession ? project?.novel.chapters : undefined} jump={jumpToChapter}
        recent={recentProjects.filter(item=>item.filePath.toLowerCase()!==filePath?.toLowerCase())}
        actions={[
          ...(activeBook ? [{name:activeBook.title, detail:'当前作品',open:enterActiveStory, edit:()=>navigateWorkspace('reading')}] : []),
          {name:'我的书架',open:()=>navigateWorkspace('library')},
          {name:'导入小说',open:()=>navigateWorkspace('novel-import')},
          ...(!IS_BROWSER ? [{name:'打开项目',open:()=>void handleOpen()}] : []),
          ...(project ? [{name:'作品编辑',open:()=>navigateWorkspace('reading')}] : []),
          {name:'后台任务',open:()=>setPanel('tasks')},
          {name:'设置',open:()=>navigateWorkspace('settings')}
        ]}/>}

      {modeDialog && (modeDialog.incoming || project) && <ReadingModeDialog references={artActions.cgEnabled}
        books={recentProjects} sourceId={draft.sourceId} seriesTitle={draft.seriesTitle}
        onSeriesChange={(sourceId, seriesTitle)=>setDraft(prev=>({...prev, sourceId, seriesTitle}))}
        book={(modeDialog.incoming ?? project)!} importing={!!modeDialog.incoming} close={() => setModeDialog(null)}
        choose={chooseMode} configured={textConfigured && !IS_BROWSER} images={imageConfigured}
        unified={!!settings && !!directorCapacity(settings.textProvider)} large={(settings?.textProvider.maxTokens ?? 0) >= 8192} />}
      {showBrowserWarn && (
        <div className="browser-warn">
          <span>浏览器预览模式 · 项目仅存于内存，AI 分析/生成、参考图编辑、密钥保存与文件操作不可用。</span>
          <button onClick={() => setShowBrowserWarn(false)} className="btn btn-ghost">知道了</button>
        </div>
      )}

      <div className="main">
        <aside className="sidebar workbench-sidebar">
          <div className="brand workspace-brand">
            <Brand/>
          </div>
          <nav className="nav" aria-label="工作台">

            <NavItem active={onBookshelf} onClick={() => navigateWorkspace('library')} label="我的书架" icon="shelf" />
            <NavItem active={page === 'novel-import'} onClick={() => navigateWorkspace('novel-import')} label="导入小说" icon="folder" />
            <NavItem active={page === 'reader'} onClick={openWorkspaceReader} label="沉浸式阅读" icon="book" disabled={!project} />
            <NavItem active={['reading','world','characters','scenes'].includes(page)}
              onClick={() => navigateWorkspace('reading')} label="作品编辑" icon="image" disabled={!project} />
            <div className="nav-divider"></div>
            <details className="editor-tools">
              <summary>更多工具</summary>
            <NavItem
              active={page === 'renpy'}
              onClick={() => navigateWorkspace('renpy')}
              label="Ren'Py 工作区"
              icon="terminal"
              disabled={!project}
            />
            </details>
            <NavItem active={page === 'settings' || page === 'quality'} onClick={() => navigateWorkspace('settings')} label="设置" icon="settings" />
          </nav>
          {busy && (
            <div className="busy-panel">
              <div className="spinner"></div>
              <div className="busy-text">{busyLabel}</div>
            </div>
          )}
          {(assetState.running || preparation.running) && (
            <div className="busy-panel background-busy" title="后台任务不会阻塞阅读">
              <div className="spinner"></div>
              <div className="busy-text">
                {preparation.running ? '后台准备阅读窗口' : assetState.running ? `后台生成画面 · ${assetState.succeeded} 张已采用` : ''}
              </div>
            </div>
          )}
          {liveStopping && <div className="busy-panel" role="status">正在关闭上一个实时阅读窗口…</div>}
          {liveSession && !liveSession.embedded && (
            <div className="busy-panel live-reader-panel" data-testid="live-reader-session">
              <div>
                <div className="busy-text">Ren'Py 实时阅读进行中</div>
                <div className="live-reader-hint">原文与后台生成在独立窗口继续</div>
              </div>
              <div className="live-reader-actions">
                <button className="btn btn-ghost btn-mini" onClick={focusLiveReader} disabled={busy}>回到 Ren'Py</button>
                <button className="btn btn-ghost btn-mini" onClick={() => void stopLiveReader()} disabled={busy}>结束阅读</button>
              </div>
            </div>
          )}
          <div className="workspace-sidebar-foot">
            <span className="workbench-dot is-ready" aria-hidden="true" />{IS_BROWSER ? '浏览器预览' : '桌面工作台已就绪'}
            <span className="version">2VN / V{APP_VERSION}</span>
          </div>
        </aside>

        <div className="workbench-main">
        {!inLibrary && <header className="workspace-topbar">
          <div className="workspace-breadcrumb"><span>工作台</span><span aria-hidden="true">/</span><strong>{PAGE_LABELS[page]}</strong></div>
          <div className="workspace-toolbar">
            {fileActions}
            {workspaceTools}
            <div className="workspace-services" aria-label="服务配置状态">
              {connections.map(({ section, label, configured, checked }) => {
                const status = checked === true ? '上次连接测试通过' : checked === false ? '上次连接测试失败' : configured ? '已配置' : '待配置';
                const tone = checked === true ? 'is-ready' : checked === false ? 'is-failed' : configured ? 'is-configured' : '';
                return <button type="button" key={label} title={`${label} · ${status}`} aria-label={`${label} · ${status}`}
                  onClick={() => {setSettingsTarget({section}); navigateWorkspace('settings');}}>
                  <span className={`workbench-dot ${tone}`} aria-hidden="true" />{label}
                </button>;
              })}
            </div>
          </div>
        </header>}
        {error && <div className="error-panel workspace-error" role="alert"><span>{error}</span>
          <button className="btn btn-ghost btn-mini" onClick={() => setError(null)}>关闭</button>
        </div>}
        <main className="content" key={onBookshelf ? 'library' : page}>
          {!onBookshelf && nextVolumeAction}
          {onBookshelf && <BookshelfPage recent={recentProjects} active={activeBook}
            favorites={favorites} toggleFavorite={toggleFavorite}
            activeDirty={dirty} activeRunning={preparation.running || assetState.running}
            appearance={appearance} onPreview={rememberPreview}
            loaded={shelfLoaded}
            project={activeBook ? project : null} suspended={!inLibrary || !!panel || !!chapterDialog || !!recoveryDialog || !!storyDialog || !!seriesView}
            toolbar={inLibrary && workspaceTools} fileActions={inLibrary && project && fileActions}
            manageSeries={!IS_BROWSER && inLibrary ? manageSeries : undefined}
            seriesPanel={!IS_BROWSER && !liveSession && <>{nextVolumeAction}<SeriesShelf key={project?.id+(project?.series?.id ?? '')}
              books={recentProjects} project={activeBook ? project : null} busy={busy || preparation.running || assetState.running}
              open={id=>recentProjects.find(r=>r.id===id)?.filePath===filePath ? void enterActiveStory() : void handleOpen(id)}
              add={addSequel}
              change={series=>{
                if (updateProject(p=>series ? {...p,series} : detachSeries(p)))
                  setNotice({text:'系列信息已更新，请保存作品后再添加续集。'});
              }}/></>}
            busy={busy} canOpenFile={!IS_BROWSER} canRecover={!project && orphanReader && !IS_BROWSER}
            shelfActions={!IS_BROWSER && !liveSession ? {task:shelfTask,remove:removeFromShelf,chapters:chaptersFromShelf} : undefined}
            onImport={() => navigateWorkspace('novel-import')} onOpenFile={() => void handleOpen()}
            onEditActive={() => navigateWorkspace('reading')} onEditRecent={id => void handleOpen(id, true)}
            onContinueActive={enterActiveStory} onContinueRecent={id => void handleOpen(id)}
            onRecover={handleRecoverReading} onDemo={() => isDemoProject(project) ? openWorkspaceReader() : void handleDemo()}
          />}
          {inLibrary && seriesView && project && <SeriesManager project={project} books={recentProjects}
            initial={seriesView} filePath={filePath} dirty={dirty} busy={busy || preparation.running || assetState.running}
            refresh={async changed=>{
              const active=recentProjects.find(b=>b.filePath===filePath);
              if(active && changed?.includes(active.id)){
                const before=projRef.current;
                const result=await window.inkscene.openRecentProject(active.id);
                if(!result.ok)throw Error(result.error);
                if(projRef.current!==before)throw Error('工作台已变化，请重新打开该作品。');
                const loaded=result.data.project;
                const previous=before!.readingProgress;
                replaceProject((Date.parse(previous.timestamp??'')||0)>(Date.parse(loaded.readingProgress.timestamp??'')||0)
                  ? {...loaded,readingProgress:previous} : loaded,false);
              }
              // Undo can legitimately restore an older checkpoint. Discard the
              // previous summary before refreshing the shelf's monotonic cache.
              if(changed?.length){
                const keys=new Set(recentProjects.filter(b=>changed.includes(b.id)).map(b=>b.recoveryKey));
                setSnapshots(entries=>entries.filter(e=>!keys.has(e.key)));
              }
              await refreshBookshelf();
            }}
            edit={updateProject} save={async()=>!!await handleSave()} close={()=>setSeriesView(undefined)} add={addSequel}/>}
          {onBookshelf && !!unlinked.length && <TaskRecovery unlinked entries={unlinked}
            disabled={busy} restore={restoreWork} forget={forgetWork}/>}
          {(page === 'reading' || page === 'novel-import') && (
            <ReadingSetupPage taskStatus={taskStatus} key={page === "reading" ? project?.id : "import"}
              project={page === 'reading' ? project : null}
              plan={page === 'reading' ? plan : EMPTY_READING_PLAN}
              planApproved={page === 'reading' && planApproved}
              isBrowser={IS_BROWSER}
              busy={busy}
              preparation={preparation}
              preparationProgress={preparationProgress}
              textConfigured={textConfigured}
              onViewTasks={()=>setPanel("tasks")}
              onChooseMode={() => setModeDialog({})}
              imageConfigured={imageConfigured}
              onPick={handlePickNovel}
              draft={draft} onDraftChange={changes=>setDraft(prev=>({...prev,...changes}))}
              onImportText={importFromText}
              onDemo={handleDemo}
              onStartPreparation={() => {
                editOnlyRef.current = false;
                void startPreparation({ automatic: false });
              }}
              onPrepareNext={() => {
                editOnlyRef.current = false;
                void startPreparation({ automatic: false, firstWindow: true });
              }}
              onFillPrompts={() => void startPreparation({ automatic:false, promptsOnly:true })}
              onReplanScenes={() => void startPreparation({ automatic:false, forceReanalysis:true, scenesOnly:true })}
              onReanalyzeBook={() => void startPreparation({ automatic: false, forceReanalysis: true })}
              onCancelPreparation={cancelPreparation}
              onRetryPreparation={retryPreparation}
              onRetryDialogue={id => void retryDialogueParagraph(id)}
              onRetryScenePrompt={retryScenePrompt}
              onRetryCharacterPrompt={retryCharacterPrompt}
              art={artActions}
              onMergeCharacters={mergeCharacters}
              onApproveReadingCharacter={approveDeferredDesign}
              onRetryPromptBatch={retryPromptBatch}
              sceneReview={{
                review:async source=>{
                  if(source!==projRef.current || assetRunningRef.current || prepBusyRef.current) return null;
                  const result=await runBusy('正在复核场景原文…',()=>window.inkscene.reviewSceneSettings(source));
                  return result?.ok && projRef.current?.scenes===source.scenes ? result.data : null;
                },
                apply:(source,decisions)=>{
                  if(source!==projRef.current || assetRunningRef.current || prepBusyRef.current || busyRef.current) return false;
                  try {
                    const next=applySceneReview(source,decisions);
                    if(safeHasApprovedReadingPlan(source) && !safeHasApprovedReadingPlan(next)) return false;
                    commitProject({...next,updatedAt:new Date().toISOString()});
                    return true;
                  } catch(e) {setError(errorMessage(e));return false;}
                }
              }}
              onProposeBeats={async(source,density)=>{
                if(source!==projRef.current || assetRunningRef.current || prepBusyRef.current) return null;
                const result=await runBusy('正在分段选择特写镜头…',()=>window.inkscene.proposeCloseups(source,density));
                return result?.ok && projRef.current?.scenes===source.scenes ? result.data : null;
              }}
              repairSteps={batch ? {done:batch.completedSteps ?? 0,total:batch.totalSteps ?? 0,stopping:batch.stop} : undefined}
              onStartRepair={startRepair} onStopRepair={stopRepair} repairReport={repairReport}
              repairProgress={batch && project ? (batch.stop ? '当前任务完成后停止' : protect ? '一键修复中' : '一键修复中 · ' + batch.stage) +
                ' · 剩余 ' + remainingRepairs(project,batch.plan.ids) + ' / ' + batch.plan.ids.size : undefined}
              onRetryPipelineWindow={(startIdx, endIdx) => void startPreparation({ automatic: false,
                range: { startIdx, endIdx }, forceReanalysis: true })}
              onConfirmPlan={confirmReadingPlan}
              onSetAutoContinue={setAutoContinue}
              liveSessionActive={liveSession !== null}
              onFocusLiveReader={focusLiveReader}
              onStopLiveReader={() => void stopLiveReader()}
              onOpenReader={openReaderRoute}
              onOpenSettings={() => setPage('settings')}
              onOpenWorld={() => setPage('world')}
              assets={shownAssets}
              editingOnly={editOnlyRef.current}
              onPause={pauseReadingPlan}
              onRetryFailed={retryFailedAssets}
              onPrioritize={prioritizeAssets}
              onReadAt={index => {
                if (liveSession && !window.confirm('实时阅读仍在运行，进度可能被同步覆盖。仍要在经典阅读器跳转吗？')) return;
                setParagraphIdx(index);
                setPage('reader');
              }}
              focusStyle={focusStyle}
              onProposeStyle={proposeStyle}
              onApproveStyle={approveStyle}
              processingImages={assetState.running}
              onAnalyze={(startIdx, endIdx) => void startPreparation({ automatic: false, range: { startIdx, endIdx }, forceReanalysis: true })}
              onUpdateStyle={updateStyle}
              onUpdateDesign={updateDesign}
              onUpdateScenePrompt={updateScenePrompt}
              selectedCharacters={selectedCharacters}
            />
          )}
          {(page === 'characters' || page === 'scenes' || page === 'quality' || page === 'world') &&
            <div className="detail-nav"><button className="shelf-link" onClick={() => navigateWorkspace(
              page === 'quality' ? 'settings' : 'reading')}>
              ← 返回{page === 'quality' ? '设置' : '作品编辑'}
            </button></div>}
          {page === 'characters' && project && (
            <CharacterStudioPage key={project.id} initialId={editorId}
              project={project}
              settings={settings}
              onUpdateDesign={updateDesign}
              onApproveDesign={approveDesign}
              onRetryCharacterPrompt={retryCharacterPrompt}
              onMergeCharacters={mergeCharacters}
              textConfigured={textConfigured}
              onGenerateAsset={(id, target, label) => {
                if (target.type !== 'character' || target.id !== id) {
                  setError('无效的角色生成目标。');
                  return;
                }
                void generateAsset(target, label);
              }}
              onImportAsset={importCharacterAsset}
              onConfirmAsset={confirmAsset}
              onUpdateReadingPose={updateReadingPose}
              onUpdatePrompt={updateCharPrompt}
              onSetPromptStatus={setCharStatus}
              onOpenStyle={openStyle}
              busy={busy || preparation.running}
              isBrowser={IS_BROWSER}
            />
          )}
          {page === 'scenes' && project && (
            <ScenesPage key={project.id} initialId={editorId}
              project={project}
              settings={settings}
              onUpdatePrompt={updateScenePrompt}
              onSetStatus={setSceneStatus}
              onSetLocation={setSceneLocation}
              onGenerate={(id, target) => {
                if (target.type !== 'scene' || target.id !== id) {
                  setError('无效的场景生成目标。');
                  return;
                }
                void generateAsset(target, '生成场景图');
              }}
              onImport={importSceneImage}
              onConfirm={id => updateProject(current => confirmSceneAsset(current, id))}
              onReviewReveal={(id, assetId, facts, pending) => updateProject(current =>
                applyAssetVisualFactsReview(current, id, assetId, facts, pending ? { safeToShowAtOffset: null } : {}))}
              onCreateCg={createEventCg}
              onReportIssue={(id, type, note) => updateProject(current => reportSceneAssetIssue(current, id, type, note))}
              onOpenStyle={openStyle}
              busy={busy || preparation.running}
              isBrowser={IS_BROWSER}
            />
          )}
          {page === 'quality' && (
            <QualityEvaluationPage project={project} session={qualitySession.current} />
          )}
          {page === 'world' && project && (
            <WorldBiblePage key={project.id} project={project} modelAvailable={!IS_BROWSER && textConfigured}
              onScan={() => updateWorldBible(true)}
              onRefine={(candidateId, retry) => updateWorldBible(false, candidateId, retry)}
              onEnable={enabled => reviseWorldBible(current => current.worldBible ? { ...current, worldBible: {
                ...current.worldBible, enabled, revision: current.worldBible.revision + 1
              } } : current)}
              onReview={(id, status) => reviseWorldBible(current => setWorldLinkStatus(current, id, status))}
              onLink={(kind, relation, from, to, proof) => reviseWorldBible(current =>
                manuallyLinkWorld(current, kind, relation, from, to, proof))} />
          )}
          {page === 'reader' && project && !liveSession?.embedded && !leaving && (
            <ReaderPage
              suspended={!!(panel || chapterDialog || storyDialog || recoveryDialog || modeDialog || seriesView)}
              developerMode={shotDiagnostics}
              onFirstTextAvailable={markClassicText}
              onBackgroundLoad={markClassicBackground}
              project={project}
              dialogue={currentDialogue}
              onSetIdx={setParagraphIdx}
              fontSize={settings?.fontSize || 16}
              optimizingPortrait={portraitOptimization.running}
              portraitOptimizationError={portraitOptimization.error}
              onOptimizePortrait={target => void optimizePortrait(target)}
              onCancelPortraitOptimization={cancelPortraitOptimization}
              statusPanel={(currentChar, backgroundDiagnostic) => (
                <ReadingStatusPanel taskStatus={taskStatus}
                  mode={project.readingMode}
                  plan={editOnlyRef.current && project.readingMode === 'production' ? { ...plan, paused: true } : plan}
                  planApproved={planApproved}
                  totalParagraphs={project.novel.paragraphs.length}
                  preparation={preparation}
                  preparationProgress={preparationProgress}
                  assets={shownAssets}
                  imageConfigured={imageConfigured}
                  textConfigured={textConfigured}
                  isDemo={isDemoProject(project)}
                  backgroundDiagnostic={backgroundDiagnostic}
                  onPause={() => pauseReadingPlan(true)}
                  onResume={() => pauseReadingPlan(false)}
                  onRetryFailed={retryFailedAssets}
                  onRetryPreparation={retryPreparation}
                  onCancelPreparation={cancelPreparation}
                  onOpenSettings={() => setPage('settings')}
                  onOpenAdjustment={() => navigateWorkspace('reading')}
                  canRedrawScene={!!currentScene?.image && plan.sceneVersions[currentScene.id] !== undefined && imageConfigured}
                  canRedrawCharacter={!!currentChar?.basePortrait && imageConfigured}
                  onRedrawScene={() => currentScene && redrawCurrentAsset({ type: 'scene', id: currentScene.id, kind: 'base' })}
                  onRedrawCharacter={() => currentChar && redrawCurrentAsset({ type: 'character', id: currentChar.id, kind: 'base' })}

                  onSetAutoContinue={setAutoContinue}
                />
              )}
            />
          )}
          {page === 'settings' && (
            <SettingsPage
              target={settingsTarget} editingOnly={editOnlyRef.current}
              keyDraft={keyDraft} setKeyDraft={setKeyDraft}
              appearance={appearance}
              project={project}
              sceneRevisits={sceneVisits.current.revisits}
              onOpenQuality={() => setPage('quality')}
              shotDiagnostics={shotDiagnostics}
              onShotDiagnostics={setShotDiagnostics}
              onAutoContinue={setAutoContinue}
              onPause={pauseReadingPlan}
              planApproved={planApproved}
              settings={settingsDraft ?? settings}
              keyStatus={keyStatus}
              onSave={saveSettingsAndKeys}
              onTest={testConnection}
              onImportWorkflow={importComfyWorkflow}
              onChange={setSettingsDraft}
              busy={busy}
            />
          )}
          {page === 'renpy' && (
            <RenpyPage
              project={project}
              isBrowser={IS_BROWSER}
              onOpenReader={() => setPage('reader')}
              onOpenSettings={() => setPage('settings')}
            />
          )}
        </main>
        </div>
      </div>
    </div>
  );

  // ---- import actions ----
  function stageFileImport(incoming:Project) {
    const {title, fullText:text, encoding} = incoming.novel;
    if ((draft.text || draft.title !== emptyImport.title) && (text !== draft.text || title !== draft.title) &&
        !window.confirm('使用所选文件替换当前导入草稿的标题和正文？')) return;
    setDraft(prev=>({...prev,title,text,encoding}));
    setModeDialog({incoming});
  }

  async function importFromText(text: string, title: string, fileEncoding?: Project['novel']['encoding']) {
    if (!await guardReplace()) return;
    try {
      const next = createProject(text, title, fileEncoding ?? draft.encoding);
      if (fileEncoding) stageFileImport(next);
      else setModeDialog({ incoming: next });
    } catch (exception) {
      setError(errorMessage(exception) || '导入失败');
    }
  }

  async function handlePickNovel(encoding: 'auto' | 'utf-8' | 'gb18030' | 'utf-16le' | 'utf-16be') {
    if (!await guardReplace()) return;
    if (IS_BROWSER) {
      setError('浏览器预览模式请使用拖拽或粘贴导入文本。');
      return;
    }
    const result = await runBusy('选择小说', () => window.inkscene.pickNovel(encoding), false);
    if (result?.ok && result.data) {
      stageFileImport(result.data);
    }
  }

  async function retryDialogueParagraph(paragraphId: string) {
    const snapshot = projRef.current;
    if (!snapshot || IS_BROWSER || prepBusyRef.current) return;
    const paragraphIndex = snapshot.novel.paragraphs.findIndex(paragraph => paragraph.id === paragraphId);
    const previous = snapshot.dialogueLines.find(line => line.paragraphId === paragraphId);
    if (paragraphIndex < 0 || !previous) return;

    const response = await runBusy(`重新分析对白 ${paragraphId}`, () =>
      window.inkscene.retryDialogue(snapshot, paragraphId));
    const current = projRef.current;
    if (!response?.ok || !current || current.id !== snapshot.id || current.novel.fullText !== snapshot.novel.fullText ||
        current.dialogueLines.find(line => line.paragraphId === paragraphId) !== previous) return;
    const annotation = response.data;

    const existingIds = new Set(current.characters.map(character => character.id));
    const absent = (id: string | null) => id !== null && !existingIds.has(id);
    const removedSpeaker = absent(annotation.speakerId) || annotation.segments?.some(part => absent(part.speakerId));
    const dialogue = removedSpeaker ? {
      ...annotation,
      ...(absent(annotation.speakerId) ? { speakerId: null, speakerName: null, emotion: null } : {}),
      ...(annotation.segments ? { segments: annotation.segments.map(part => absent(part.speakerId)
        ? { ...part, speakerId: null, speakerName: null, emotion: null, action: null } : part) } : {}),
      presentationDiagnostic: annotation.presentationDiagnostic ?? {
        status: 'needs_review' as const, reason: '重新分析引用了尚未收录到当前项目的说话人，已取消绑定。'
      }
    } : annotation;
    commitProject({ ...current, dialogueLines: current.dialogueLines.map(line => line === previous ? dialogue : line) });
  }

  async function retryScenePrompt(sceneId: string) {
    const snapshot = projRef.current;
    if (!snapshot) throw new Error('请先打开项目。');
    if (IS_BROWSER) throw new Error('请在桌面应用中重试。');
    if (prepBusyRef.current || busyRef.current) throw new Error('正在处理其他任务，请稍后重试。');
    const previous = snapshot.scenes.find(scene => scene.id === sceneId);
    if (!previous) throw new Error('找不到这个场景。');
    if (assetStateRef.current.running && assetStateRef.current.currentId === sceneId) throw new Error('此画面正在处理中。');
    const automatic = !editOnlyRef.current && !snapshot.readingPlan.paused && sceneRepairs(snapshot).includes(previous);
    const response = await runBusy('重新生成场景提示词', async () => {
      try { return await window.inkscene.retryScenePrompt(snapshot, sceneId, automatic); }
      catch (error) { return { ok: false as const, error: errorMessage(error) }; }
    });
    if (!response) throw new Error('本次请求已中断，请重试。');
    if (!response.ok) throw new Error(response.error);
    const current = projRef.current;
    if (!current || current.id !== snapshot.id || current.novel !== snapshot.novel ||
        current.scenes.find(scene => scene.id === sceneId) !== previous || current.visualStyle !== snapshot.visualStyle) {
      throw new Error('项目、场景或画风已变更，请按当前内容重新生成。');
    }
    if (automatic) {
      if (response.data.scene.id !== sceneId) throw new Error('返回的画面不匹配。');
      commitProject(applySceneRepair(current, response.data));
      queueMicrotask(() => kickSchedulerRef.current());
      if (response.data.repairFailed) throw new Error('提示词未通过复核，本次未作画。');
      return;
    }
    const { scene: draft, environmentReview } = response.data;
    const next = { ...current, scenes: current.scenes.map(scene => scene.id === sceneId ? draft : scene) };
    const book = next.storyState?.bookPreparation;
    if (next.storyState && book?.sourceChecks) {
      const visualReviews = { ...book.visualReviews };
      if (environmentReview && readingReviewFingerprint(next, 'environment', sceneId) === environmentReview) {
        visualReviews[sceneId] = environmentReview;
      } else {
        delete visualReviews[sceneId];
      }
      const updatedBook = { ...book, visualReviews };
      next.storyState = { ...next.storyState, bookPreparation: updatedBook };
      updatedBook.pending = getBookPreparationPending(next);
    }
    commitProject(next);
  }
}

// ---- module-level helpers ----
function targetIdLabel(project: Project, target: ImageTarget): string {
  if (target.type === 'scene') {
    const scene = project.scenes.find(item => item.id === target.id);
    return scene?.summary?.trim() ? `场景：${scene.summary}` : `场景 ${target.id}`;
  }
  const character = project.characters.find(item => item.id === target.id);
  const name = character?.name || target.id;
  if (target.kind === 'base' || (!target.kind && !target.expression)) return `${name} · 基准立绘`;
  if (target.kind === 'expression') return `${name} · ${target.expression || '表情'}表情`;
  if (target.kind === 'pose') return `${name} · ${target.pose || ''}姿态`;
  return target.kind ? `${name} · ${target.kind}参考图` : name;
}

function NavItem({ active, onClick, label, icon, disabled }: { active: boolean; onClick: () => void; label: string; icon: WorkspaceIconName; disabled?: boolean }) {
  return (
    <button className={`nav-item ${active ? 'active' : ''}`} type="button" onClick={onClick} disabled={disabled}
      aria-label={label} title={label} aria-current={active ? 'page' : undefined}>
      {active && <motion.i className="current-page" layoutId="workbench-current" transition={motionTokens.spring.snappy}/>}
      <span className="nav-icon"><WorkspaceIcon name={icon} /></span>
      <span className="nav-label">{label}</span>
    </button>
  );
}

export default App;
