import type { LiveReaderEvent, ReaderTarget, SlotChoice } from '@shared/live-reader-api';
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import type { Project } from '@shared/schema';
import { spoilerEnabled } from '@shared/spoiler-protection';
import { displayedStoryPage } from '@shared/story-entry';
import { sameBook, samePosition } from '@shared/reading-progress';
import { readReadingPlan } from '../reading';
import type { PreparationUiState } from '../pages/ReadingSetupPage';
import type { AssetPipelineState } from '../reading-tasks';
import type { LiveReaderCommand } from '@shared/live-reader-api';
import {
  buildLiveReaderStatus,
  decideLiveEvent,
  hasLiveReaderStart,
  hasLiveReaderStop,
  hasLiveReaderUpdate,
  liveProgressParagraphIndex,
  createLiveSignatureCache,
  liveReaderBridge,
  type LiveSession
} from '../live-reader';

const IS_BROWSER = typeof window !== 'undefined' && !window.inkscene;
function errorMessage(error: unknown) { return (error as Error)?.message || String(error); }

interface LaunchOptions { load?: SlotChoice; target?: ReaderTarget; separate?: boolean; preview?: boolean }
interface ReaderFailure { message: string; embedded: boolean; retry: LaunchOptions }

interface SessionOptions {
  project: Project | null;
  projRef: MutableRefObject<Project | null>;
  preferProject: MutableRefObject<boolean>;
  assetState: AssetPipelineState;
  preparation: PreparationUiState;
  taskStatus: string;
  setError(error: string): void;
  separateReader?: boolean;
  glass?: { blur: number; density: number; paused: boolean };
  setPage(page: 'reading' | 'library'): void;
  commitProject(next: Project): void;
  persistentSnapshot(book: Project): Project;
  onProgress(): void;
}

export function useLiveSession(options: SessionOptions) {
  const { project, projRef, preferProject, assetState, preparation, setError, setPage, commitProject } = options;
  const callbacks = useRef(options);
  callbacks.current = options;
  const preparationRef = useRef(preparation);
  preparationRef.current = preparation;
  const assetStateRef = useRef(assetState);
  assetStateRef.current = assetState;
  const [liveSession, setLiveSession] = useState<LiveSession | null>(null);
  const liveSessionRef = useRef<LiveSession | null>(null);
  const livePendingProjectRef = useRef<string | null>(null);
  const liveLaunchingRef = useRef<{ projectId: string; task: Promise<boolean> } | null>(null);
  const [liveStopping, setLiveStopping] = useState(false);
  const [readerFailure, setReaderFailure] = useState<ReaderFailure | null>(null);
  const launchOptions = useRef<LaunchOptions>({});
  // A fast SDK error can arrive over the event channel before the start
  // request returns its session id. Replay only events for the accepted id.
  const earlyEvents = useRef<LiveReaderEvent[]>([]);
  const receiveEvent = useRef<(event: LiveReaderEvent) => void>(() => {});
  const liveLastProjectSignatureRef = useRef<string | null>(null);
  const liveLastStatusSignatureRef = useRef<string | null>(null);
  const liveUpdateChainRef = useRef<Promise<void>>(Promise.resolve());
  const liveUpdateQueuedRef = useRef(false);
  const liveForceUpdateRef = useRef(false);
  const liveUpdateRetryRef = useRef<{ sessionId: string; project: string; status: string; attempts: number } | null>(null);
  const liveStopChainRef = useRef<Promise<void>>(Promise.resolve());
  const liveProgressSeenRef = useRef<{ sessionId: string; sequence: number } | null>(null);
  const liveCommandRef = useRef<(command: LiveReaderCommand) => void>(() => undefined);

  const setLiveSessionSafe = useCallback((next: LiveSession | null) => {
    liveSessionRef.current = next;
    setLiveSession(next);
    if (!next) liveProgressSeenRef.current = null;
  }, []);

  const currentLiveProjectSignature = useMemo(createLiveSignatureCache, []);

  const sendLiveUpdate = useCallback((forceProject = false): void => {
    if (!liveSessionRef.current) return;
    liveForceUpdateRef.current ||= forceProject;
    if (liveUpdateQueuedRef.current) return;
    liveUpdateQueuedRef.current = true;
    const run = async () => {
      liveUpdateQueuedRef.current = false;
      const force = liveForceUpdateRef.current;
      liveForceUpdateRef.current = false;
      const active = liveSessionRef.current;
      const api = liveReaderBridge();
      const current = projRef.current;
      if (!active || !current || current.id !== active.projectId || !hasLiveReaderUpdate(api)) return;
      const { sessionId } = active;
      const assetStateValue = assetStateRef.current;
      const status = buildLiveReaderStatus({
        project: current,
        taskStatus: callbacks.current.taskStatus,
        plan: readReadingPlan(current),
        preparing: preparationRef.current.running,
        preparationFailed: !!preparationRef.current.error,
        currentLabel: spoilerEnabled(current) ? undefined : assetStateValue.currentLabel,
        generating: assetStateValue.running,
        succeeded: assetStateValue.succeeded,
        failed: assetStateValue.failures.length
      });
      const glass = callbacks.current.glass;
      if (glass) status.glass = {blur:glass.blur, density:glass.density, paused:glass.paused};
      status.generating = assetStateValue.running;
      const projectSignature = currentLiveProjectSignature(current);
      const statusSignature = JSON.stringify(status);
      const projectChanged = force || liveLastProjectSignatureRef.current !== projectSignature;
      if (!projectChanged && liveLastStatusSignatureRef.current === statusSignature) return;
      const result = await api.liveReaderUpdate(sessionId, projectChanged ? callbacks.current.persistentSnapshot(current) : null, status).catch(() => null);
      if (liveSessionRef.current?.sessionId !== sessionId) return;
      if (result?.ok) {
        liveLastProjectSignatureRef.current = projectSignature;
        liveLastStatusSignatureRef.current = statusSignature;
        liveUpdateRetryRef.current = null;
        return;
      }
      const old = liveUpdateRetryRef.current;
      const attempts = old?.sessionId === sessionId && old.project === projectSignature && old.status === statusSignature
        ? old.attempts + 1 : 1;
      const retry = { sessionId, project: projectSignature, status: statusSignature, attempts };
      liveUpdateRetryRef.current = retry;
      if (attempts <= 2) setTimeout(() => {
        if (liveUpdateRetryRef.current === retry && liveSessionRef.current?.sessionId === sessionId) sendLiveUpdate(force);
      }, attempts * 500);
    };
    // One queued update takes the latest snapshot, even during a burst of completed assets.
    liveUpdateChainRef.current = liveUpdateChainRef.current.then(run, run);
  }, [currentLiveProjectSignature]);

  const stopLiveReader = useCallback(async (): Promise<void> => {
    const active = liveSessionRef.current;
    setReaderFailure(null);
    earlyEvents.current = [];
    setLiveSessionSafe(null);
    livePendingProjectRef.current = null;
    liveLastProjectSignatureRef.current = null;
    liveLastStatusSignatureRef.current = null;
    liveUpdateRetryRef.current = null;
    liveForceUpdateRef.current = false;
    liveProgressSeenRef.current = null;
    if (!active) return;
    const api = liveReaderBridge();
    if (!hasLiveReaderStop(api)) return;
    const performStop = async () => {
      try {
        // 主进程拥有真实进程生命周期；这里只请求关闭桥并让游戏安全停止/离线。
        await api.liveReaderStop!(active.sessionId);
      } catch {
        // 停止失败不应阻断项目切换或返回管理界面。
      }
    };
    setLiveStopping(true);
    const next = liveStopChainRef.current.then(performStop, performStop);
    liveStopChainRef.current = next;
    await next;
    if (liveStopChainRef.current === next) setLiveStopping(false);
  }, [setLiveSessionSafe]);

  const launchLiveReader = useCallback(async (snapshot: Project, request: LaunchOptions): Promise<boolean> => {
    const separate = request.separate ?? callbacks.current.separateReader;
    const fail = (message: string) => {
      if (projRef.current && sameBook(projRef.current, snapshot))
        setReaderFailure({message, embedded: !separate, retry: request});
      return false;
    };
    setReaderFailure(null);
    if (IS_BROWSER) return fail('请在 2VN 桌面版中进入故事。浏览器仅支持编辑预览。');
    const api = liveReaderBridge();
    if (!hasLiveReaderStart(api)) return fail('阅读接口尚未就绪，请重新启动 2VN。');
    try {
      // 等项目切换/结束产生的 stop 完成，避免旧会话仍占用端口/进程时启动新会话。
      await liveStopChainRef.current;
      const active = liveSessionRef.current;
      if (active && active.projectId !== snapshot.id) {
        // 项目切换：先通过服务器结束旧会话；真实进程仍由主进程管理。
        await stopLiveReader();
      }
      if (!projRef.current || !sameBook(projRef.current, snapshot)) return false;
      earlyEvents.current = [];
      livePendingProjectRef.current = snapshot.id;
      // 约定：立即返回 sessionId，实际窗口随后启动；同一项目重复调用由主进程聚焦现有会话。
      const result = await api.liveReaderStart(callbacks.current.persistentSnapshot(snapshot), preferProject.current, !separate, request.load, request.target);
      if (!result.ok) return fail(result.error || '无法启动 Ren’Py 阅读器。');
      if (!projRef.current || !sameBook(projRef.current, snapshot)) {
        // 启动期间项目已切换：不要把这个晚到会话挂到另一个项目。
        if (hasLiveReaderStop(api)) await api.liveReaderStop(result.data.sessionId).catch(() => undefined);
        return false;
      }

      const returned: LiveSession = { ...result.data, projectId: snapshot.id };
      const current = liveSessionRef.current;
      if (current && current.sessionId !== returned.sessionId) {
        // 启动竞态已接受了另一个会话：保留先建立的会话，关闭多出来的窗口。
        if (hasLiveReaderStop(api)) await api.liveReaderStop(returned.sessionId).catch(() => undefined);
        return current.projectId === snapshot.id;
      }

      if (!current) launchOptions.current = request;
      setLiveSessionSafe(current?.mounted ? {...returned,mounted:true} : returned);
      livePendingProjectRef.current = null;
      if (current?.sessionId !== returned.sessionId) liveLastProjectSignatureRef.current = currentLiveProjectSignature(snapshot);
      liveLastStatusSignatureRef.current = null;
      liveProgressSeenRef.current = null;
      // start 已经携带项目快照；初始更新只发送状态，避免重复发送整份项目。
      sendLiveUpdate(active?.projectId === snapshot.id);
      setPage('reading');
      const buffered = earlyEvents.current;
      earlyEvents.current = [];
      for (const event of buffered) {
        if (event.sessionId === returned.sessionId) receiveEvent.current(event);
      }
      return !!liveSessionRef.current;
    } catch (exception) {
      return fail(errorMessage(exception));
    } finally {
      if (livePendingProjectRef.current === snapshot.id) livePendingProjectRef.current = null;
    }
  }, [currentLiveProjectSignature, sendLiveUpdate, setLiveSessionSafe, stopLiveReader]);

  const startLiveReader = useCallback((snapshot: Project, request: LaunchOptions = {}) => {
    const pending = liveLaunchingRef.current;
    if (pending?.projectId === snapshot.id) return pending.task;
    // 快速连续切书时等待晚到的旧会话清理完成，只启动仍在前台的项目。
    const task = (pending?.task ?? Promise.resolve()).then(() => launchLiveReader(snapshot, request)).finally(() => {
      if (liveLaunchingRef.current?.task === task) liveLaunchingRef.current = null;
    });
    liveLaunchingRef.current = { projectId: snapshot.id, task };
    return task;
  }, [launchLiveReader]);

  // ---- live reader events ----
  useEffect(() => {
    const api = liveReaderBridge();
    if (!api || typeof api.onLiveReaderEvent !== 'function') return;
    receiveEvent.current = event => {
      if (!event || typeof event !== 'object') return;
      if (!liveSessionRef.current && livePendingProjectRef.current === event.projectId) {
        earlyEvents.current.push(event);
        return;
      }
      const decision = decideLiveEvent({
        event,
        active: liveSessionRef.current,
        pendingProjectId: livePendingProjectRef.current,
        currentProjectId: projRef.current?.id ?? null
      });
      if (decision === 'ignore') return;

      if (decision === 'adopt-started' && event.kind === 'started') {
        // started 早于 start IPC 返回时，先接管会话；projectId 已由过滤函数校验。
        setLiveSessionSafe({ sessionId: event.sessionId, projectId: event.projectId });
        livePendingProjectRef.current = null;
        liveProgressSeenRef.current = null;
        liveLastProjectSignatureRef.current = null;
        liveLastStatusSignatureRef.current = null;
        sendLiveUpdate();
        return;
      }

      if (event.kind === 'mounted' || event.kind === 'detached') {
        const active = liveSessionRef.current;
        if (active) setLiveSessionSafe({...active, embedded:event.kind==='mounted', mounted:event.kind==='mounted'});
        return;
      }
      if (event.kind === 'recovery-error') {
        setError(event.error);
        return;
      }

      if (event.kind === 'progress') {
        preferProject.current = false;
        const current = projRef.current;
        if (!current || current.id !== event.projectId) return;
        const seen = liveProgressSeenRef.current;
        if (seen && seen.sessionId === event.sessionId && seen.sequence === event.progress.sequence) {
          // 重复上报（如请求重试）不重复改写项目。
          return;
        }
        liveProgressSeenRef.current = { sessionId: event.sessionId, sequence: event.progress.sequence };
        const index = liveProgressParagraphIndex(current, event.progress);
        if (index === null) return;
        if (!launchOptions.current.preview) callbacks.current.onProgress();
        const next = displayedStoryPage(current, index, event.progress);
        launchOptions.current = {preview:launchOptions.current.preview, separate:launchOptions.current.separate};
        if (current.readingProgress.liveSourceStart === undefined || !samePosition(current,next)) commitProject(next);
        return;
      }

      if (event.kind === 'closed') {
        const embedded = liveSessionRef.current?.embedded;
        const wasActive = liveSessionRef.current?.sessionId === event.sessionId;
        setLiveSessionSafe(null);
        livePendingProjectRef.current = null;
        liveLastProjectSignatureRef.current = null;
        liveLastStatusSignatureRef.current = null;
        if (wasActive) {
          setPage(embedded && !event.error ? 'library' : 'reading');
          if (event.error) setReaderFailure({message:event.error, embedded:!!embedded, retry:launchOptions.current});
        }
        return;
      }

      if (event.kind === 'command') {
        liveCommandRef.current(event.command);
      }
    };
    return api.onLiveReaderEvent(event => receiveEvent.current(event));
  }, [commitProject, sendLiveUpdate, setLiveSessionSafe]);

  // 素材落地后立即通知原生窗口。普通状态合并发送，单纯阅读推进不重发项目。
  const liveVisualSignature = liveSession && project ? currentLiveProjectSignature(project) : null;
  useEffect(() => {
    if (!liveSession) return;
    if (liveVisualSignature !== liveLastProjectSignatureRef.current) {
      sendLiveUpdate();
      return;
    }
    const timer = setTimeout(() => sendLiveUpdate(), 350);
    return () => clearTimeout(timer);
  }, [
    liveSession,
    liveVisualSignature,
    options.taskStatus, options.glass,
    preparation.running,
    preparation.error,
    assetState.running,
    assetState.currentLabel,
    assetState.succeeded,
    assetState.failures.length,
    sendLiveUpdate
  ]);

  function retryReader(separate = false) {
    if (!readerFailure || !projRef.current) return;
    void startLiveReader(projRef.current, { ...readerFailure.retry, ...(separate && {separate:true}) });
  }

  return { readerFailure, dismissReaderFailure: () => setReaderFailure(null), retryReader, liveSession, liveSessionRef, liveStopping, liveCommandRef, sendLiveUpdate, stopLiveReader, startLiveReader };
}
