import { contextBridge, ipcRenderer } from 'electron';
import type {
  CharacterPromptRetryResult,
  ConnectionKind,
  GenerateImageOptions,
  ImageProgressEvent,
  ImageTarget,
  InkSceneAPI,
  ReadingPreparationProgress,
  ReadingPreparationResult,
  Result,
  ScenePromptRetryResult
} from '../shared/bridge';
import type {
  AppSettings, Project, DialogueLine, Scene, VisualStyleProposal, CharacterDesignProposal
} from '../shared/schema';
import type { OptimizePortraitResult, PortraitCutoutTarget } from '../shared/portrait-cutout';
import { ANALYSIS_PIPELINE_STAGES } from '../shared/constants';
import { QUALITY_CHANNELS } from '../shared/quality-evaluation';
import { LIVE_READER_CHANNELS, type StoryBook, type SlotChoice, type ReaderTarget, type LiveReaderEvent, type LiveReaderStatus } from '../shared/live-reader-api';
import {
  RENPY_CHANNELS,
  type RenpyAction,
  type RenpyInspection,
  type RenpyJobStatus,
  type RenpyMode,
  type RenpySdkInfo
} from '../shared/renpy-api';

function invoke<T>(channel: string, ...args: unknown[]): Promise<Result<T>> {
  return ipcRenderer.invoke(channel, ...args);
}

const IMAGE_PHASES = new Set(['submitting', 'queued', 'running', 'downloading', 'matting']);
const READING_STAGES = new Set<string>(['analysis', ...ANALYSIS_PIPELINE_STAGES]);

function isImageProgressEvent(value: unknown): value is ImageProgressEvent {
  if (!value || typeof value !== 'object') return false;
  const event = value as Record<string, unknown>;
  return typeof event.requestId === 'string' && typeof event.phase === 'string' && IMAGE_PHASES.has(event.phase);
}

function isReadingPreparationProgress(value: unknown): value is ReadingPreparationProgress {
  if (!value || typeof value !== 'object') return false;
  const event = value as Record<string, unknown>;
  const retry = event.retry;
  if (retry !== undefined) {
    if (!retry || typeof retry !== 'object') return false;
    const details = retry as Record<string, unknown>;
    if (!Number.isSafeInteger(details.attempt) || !Number.isSafeInteger(details.limit) ||
        !Number.isSafeInteger(details.startIdx) || !Number.isSafeInteger(details.endIdx) ||
        typeof details.reason !== 'string') return false;
  }
  return typeof event.requestId === 'string' &&
    typeof event.stage === 'string' && READING_STAGES.has(event.stage) &&
    typeof event.completed === 'number' && Number.isFinite(event.completed) &&
    typeof event.total === 'number' && Number.isFinite(event.total) &&
    typeof event.message === 'string';
}

const api: InkSceneAPI = {
  bootstrapWorldBible: project => invoke('worldBible:bootstrap', project),
  refineWorldBible: (project, request) => invoke('worldBible:refine', project, request),
  listQualityReports: () => invoke(QUALITY_CHANNELS.list),
  readQualityReport: id => invoke(QUALITY_CHANNELS.read, id),
  importQualityReport: () => invoke(QUALITY_CHANNELS.import),
  evaluateQualitySnapshot: (project, observations, openedAt) => invoke(QUALITY_CHANNELS.snapshot, project, observations, openedAt),
  saveQualityPortraitReview: (id, sampleId, review) => invoke(QUALITY_CHANNELS.review, id, sampleId, review),
  getBackgroundMetrics: (projectId: string) => invoke('getBackgroundMetrics', projectId),
  getImageDiagnostics: (projectId: string) => invoke('getImageDiagnostics', projectId),
  storySaves: (project: StoryBook) => invoke(LIVE_READER_CHANNELS.saves, project),
  storyPreviews: (ticket:string, slots:string[]) => invoke(LIVE_READER_CHANNELS.previews, ticket, slots),
  liveReaderStart: (project: Project, preferProject?: boolean, embed?: boolean, load?: SlotChoice, target?: ReaderTarget) =>
    invoke(LIVE_READER_CHANNELS.start, project, preferProject, embed, load, target),
  liveFullscreen: (id: string) => invoke(LIVE_READER_CHANNELS.fullscreen, id),
  liveReaderUpdate: (sessionId: string, project: Project | null, status: LiveReaderStatus) =>
    invoke(LIVE_READER_CHANNELS.update, sessionId, project, status),
  liveReaderStop: (sessionId: string) => invoke(LIVE_READER_CHANNELS.stop, sessionId),
  liveReaderRecovery: (project?: Project) => invoke(LIVE_READER_CHANNELS.recovery, project),
  onLiveReaderEvent: listener => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: LiveReaderEvent) => listener(payload);
    ipcRenderer.on(LIVE_READER_CHANNELS.event, wrapped);
    return () => ipcRenderer.removeListener(LIVE_READER_CHANNELS.event, wrapped);
  },
  renpyPickDirectory: (purpose: 'sdk' | 'export') =>
    invoke<string | null>(RENPY_CHANNELS.pickDirectory, purpose),
  renpyDetectSdk: (directory: string) =>
    invoke<RenpySdkInfo>(RENPY_CHANNELS.detectSdk, directory),
  renpyInspect: (project: Project) =>
    invoke<RenpyInspection>(RENPY_CHANNELS.inspect, project),
  renpyStart: (project: Project, action: RenpyAction, mode: RenpyMode) =>
    invoke<RenpyJobStatus>(RENPY_CHANNELS.start, project, action, mode),
  renpyStatus: () => invoke<RenpyJobStatus>(RENPY_CHANNELS.status),
  renpyRelint: () => invoke<RenpyJobStatus>(RENPY_CHANNELS.relint),
  renpyReveal: (kind: 'output' | 'log') =>
    invoke<null>(RENPY_CHANNELS.reveal, kind),
  getSettings: () => invoke('getSettings'),
  saveSettings: (settings: AppSettings, keys?: { text?: string; image?: string; clearText?: boolean; clearImage?: boolean }) =>
    invoke('saveSettings', settings, keys),
  testConnection: (kind?: ConnectionKind) => invoke('testConnection', kind),
  pickNovel: (encoding: 'auto' | 'utf-8' | 'gb18030' | 'utf-16le' | 'utf-16be') => invoke('pickNovel', encoding),
  rememberPosition: (instance: string, position: Project['readingProgress'], summary: import('../shared/bookshelf').BookSummary) =>
    invoke('rememberPosition', instance, position, summary),
  removeFromShelf: (id: string, trashKey?: string) => invoke('removeFromShelf', id, trashKey),
  lastReaderKey: () => invoke('lastReaderKey'),
  stageOpen: (id?: string) => invoke('stageOpen', id),
  resolveOpen: (token: string, accept: boolean) => invoke('resolveOpen', token, accept),
  openProject: () => invoke('openProject'),
  checkpointChanges: (input: import('../shared/checkpoint').CheckpointTransfer) => invoke('checkpointChanges', input),
  mergeCharacters: (project, choice) => invoke('mergeCharacters', project, choice),
  retainMedia: urls => invoke('retainMedia', urls),
  checkpointWork: (project: Project) => invoke('checkpointWork', project),
  listWork: () => invoke('listWork'),
  forgetWork: (key: string) => invoke('forgetWork', key),
  recoverWork: (key: string) => invoke('recoverWork', key),
  readPoster: (id:string) => invoke('readPoster',id),
  readShelfPreview: (id,pin) => invoke('readShelfPreview',id,pin),
  libraryTitleBar: dark => invoke('libraryTitleBar',dark),
  listRecentProjects: () => invoke('listRecentProjects'),
  seriesDesk: input=>invoke('seriesDesk',input),
  onSeriesProgress: listener=>{
    const handler=(_:Electron.IpcRendererEvent,message:unknown)=>{if(typeof message==='string')listener(message);};
    ipcRenderer.on('seriesProgress',handler);
    return ()=>{ipcRenderer.removeListener('seriesProgress',handler);};
  },
  seriesSource: id => invoke('seriesSource',id),
  openRecentProject: (id: string) => invoke('openRecentProject', id),
  saveProject: (project: Project, saveAs?: boolean) => invoke('saveProject', project, saveAs),
  retryDialogue: (project: Project, paragraphId: string) => invoke<DialogueLine>('retryDialogue', project, paragraphId),
  retrySceneEnvironment: (project: Project, sceneId: string) =>
    invoke<Scene>('retrySceneEnvironment', project, sceneId),
  proposeCloseups: (project,density) => invoke<{scenes:Project['scenes'];failed:number;batches:number}>('proposeCloseups',project,density),
  retryScenePrompt: (project: Project, sceneId: string, automatic?: boolean | 'gallery' | 'batch') =>
    invoke<ScenePromptRetryResult>('retryScenePrompt', project, sceneId, automatic),
  proposeVisualStyle: (project: Project) =>
    invoke<VisualStyleProposal>('proposeVisualStyle', project),
  proposeCharacterDesign: (project: Project, characterId: string) =>
    invoke<CharacterDesignProposal>('proposeCharacterDesign', project, characterId),
  reviewSceneSettings: (project,ids) => invoke<import('../shared/scene-audit').SceneReviewResult>('reviewSceneSettings', project, ids),
  reviewRepairPrompt: (project: Project, id: string) => invoke<boolean>('reviewRepairPrompt', project, id),
  retryCharacterPrompt: (project: Project, characterId: string, requireReview?: boolean) =>
    invoke<CharacterPromptRetryResult>('retryCharacterPrompt', project, characterId, requireReview),
  prepareReading: (project, startIdx, endIdx, requestId, wholeBook, forceReanalysis, mode) =>
    invoke<ReadingPreparationResult>('prepareReading', project, startIdx, endIdx, requestId, wholeBook, forceReanalysis, mode),
  onReadingPreparationProgress: (listener: (event: ReadingPreparationProgress) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: unknown) => {
      if (isReadingPreparationProgress(payload)) listener(payload);
    };
    ipcRenderer.on('readingPreparationProgress', wrapped);
    return () => ipcRenderer.removeListener('readingPreparationProgress', wrapped);
  },
  generateImage: (project: Project, target: ImageTarget, requestIdOrOptions?: string | GenerateImageOptions) =>
    invoke('generateImage', project, target, requestIdOrOptions),
  optimizePortrait: (project: Project, target: PortraitCutoutTarget) =>
    invoke<OptimizePortraitResult>('optimizePortrait', project, target),
  cancelPortraitOptimization: () => invoke<null>('cancelPortraitOptimization'),
  importComfyWorkflow: () => invoke('importComfyWorkflow'),
  pickImage: () => invoke('pickImage'),
  cancelRequests: () => invoke('cancelRequests'),
  onImageProgress: (listener: (event: ImageProgressEvent) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: unknown) => {
      if (isImageProgressEvent(payload)) listener(payload);
    };
    ipcRenderer.on('imageProgress', wrapped);
    return () => ipcRenderer.removeListener('imageProgress', wrapped);
  }
};

contextBridge.exposeInMainWorld('inkscene', api);

export {};
