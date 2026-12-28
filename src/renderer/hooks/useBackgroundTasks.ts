import { useCallback, useEffect, useRef, useState } from 'react';
import type { ImageTarget } from '@shared/bridge';
import type { AssetPipelineState } from '../components/ReadingStatusPanel';
import type { PreparationUiState } from '../pages/ReadingSetupPage';
import { readingIpc, type ReadingPreparationProgressEvent } from '../reading-flow-api';

const IS_BROWSER = typeof window !== 'undefined' && !window.inkscene;

const IDLE_PREPARATION: PreparationUiState = {
  running: false,
  requestId: null,
  error: null,
  startIdx: 0,
  endIdx: 0,
  automatic: false
};

const IDLE_ASSETS: AssetPipelineState = {
  running: false,
  currentLabel: '',
  phase: '',
  succeeded: 0,
  failures: []
};

// Analysis and image generation share one provider gate, but have independent cancellation tokens.
export function useBackgroundTasks(setBusyLabel: (label: string) => void) {
  const productionAuto = useRef(false);
  const [preparation, setPreparation] = useState<PreparationUiState>(IDLE_PREPARATION);
  const [preparationProgress, setPreparationProgress] = useState<ReadingPreparationProgressEvent | null>(null);
  const [assetState, setAssetState] = useState<AssetPipelineState>(IDLE_ASSETS);
  const imageRequestRef = useRef<string | null>(null);
  const backgroundImageRequestRef = useRef<string | null>(null);
  // ---- single in-flight IPC gate ----
  const ipcTailRef = useRef<Promise<void>>(Promise.resolve());
  const runExclusive = useCallback(<T,>(fn: () => Promise<T>): Promise<T> => {
    const previous = ipcTailRef.current.catch(() => undefined);
    let release!: () => void;
    const current = new Promise<void>(resolve => { release = resolve; });
    ipcTailRef.current = previous.then(() => current);
    return previous.then(async () => {
      try {
        return await fn();
      } finally {
        release();
      }
    });
  }, []);

  // ---- background scheduler refs ----
  const prepTokenRef = useRef(0);
  const prepBusyRef = useRef(false);
  const prepCurrentRef = useRef<{ requestId: string; automatic: boolean; wholeBook: boolean; submitted: boolean } | null>(null);
  const prepProgressRequestRef = useRef<string | null>(null);
  const prepAutoBlockedRef = useRef(false);
  const assetRunTokenRef = useRef(0);
  const assetRunningRef = useRef(false);
  const assetKickAgainRef = useRef(false);
  const failedKeysRef = useRef<Set<string>>(new Set());
  const priorityKeys = useRef(new Set<string>());
  const redrawTasksRef = useRef<Map<string, ImageTarget>>(new Map());
  const attemptsRef = useRef<Map<string, number>>(new Map());
  const autoPrepIdxRef = useRef<string | null>(null);
  const editOnlyRef = useRef(false);
  const prevApprovedRef = useRef(false);
  const kickSchedulerRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    if (IS_BROWSER) return;
    const remove = window.inkscene.onImageProgress(event => {
      const labels: Record<string, string> = {
        submitting: '提交生图任务',
        uploading: '上传参考图到 ComfyUI',
        queued: '生图任务排队中',
        running: '正在生成图片',
        downloading: '正在下载生成图像',
        matting: '本地抠像：去除立绘背景'
      };
      if (event.requestId === imageRequestRef.current) {
        if (labels[event.phase]) setBusyLabel(labels[event.phase]);
        return;
      }
      if (event.requestId === backgroundImageRequestRef.current) {
        setAssetState(previous => ({ ...previous, phase: labels[event.phase] || previous.phase }));
      }
    });
    return remove;
  }, []);

  useEffect(() => {
    if (IS_BROWSER) return;
    const api = readingIpc();
    if (!api || typeof api.onReadingPreparationProgress !== 'function') return;
    return api.onReadingPreparationProgress(event => {
      if (event.requestId !== prepProgressRequestRef.current) return;
      setPreparationProgress(event);
    });
  }, []);

  // ---- background invalidation ----
  const invalidateBackground = useCallback((cancelMain: boolean) => {
    assetRunTokenRef.current += 1;
    assetRunningRef.current = false;
    priorityKeys.current.clear();
    redrawTasksRef.current.clear();
    prepTokenRef.current += 1;
    prepCurrentRef.current = null;
    prepBusyRef.current = false;
    prepProgressRequestRef.current = null;
    backgroundImageRequestRef.current = null;
    assetKickAgainRef.current = false;
    setPreparation(IDLE_PREPARATION);
    setPreparationProgress(null);
    setAssetState(previous => ({ ...previous, running: false, currentLabel: '', phase: '' }));
    if (cancelMain && !IS_BROWSER) {
      void window.inkscene.cancelRequests();
    }
  }, []);

  const resetBackground = useCallback(() => {
    editOnlyRef.current = false;
    productionAuto.current = false;
    prevApprovedRef.current = false;
    autoPrepIdxRef.current = null;
    prepAutoBlockedRef.current = false;
    failedKeysRef.current.clear();
    attemptsRef.current.clear();
    setAssetState(IDLE_ASSETS);
    invalidateBackground(true);
  }, [invalidateBackground]);

  return {
    preparation, setPreparation, preparationProgress, setPreparationProgress, assetState, setAssetState,
    runExclusive, resetBackground, invalidateBackground, imageRequestRef, backgroundImageRequestRef,
    productionAuto, prepTokenRef, prepBusyRef, prepCurrentRef, prepProgressRequestRef, prepAutoBlockedRef,
    assetRunTokenRef, assetRunningRef, assetKickAgainRef, failedKeysRef, priorityKeys, redrawTasksRef,
    attemptsRef, autoPrepIdxRef, editOnlyRef, prevApprovedRef, kickSchedulerRef
  };
}
