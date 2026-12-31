import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Project } from '@shared/schema';
import type {
  RenpyAction,
  RenpyInspection,
  RenpyIssue,
  RenpyJobStatus,
  RenpyMode,
  RenpyPhase
} from '@shared/renpy-api';

const ACTIVE_PHASES: readonly RenpyPhase[] = [
  'checking',
  'exporting',
  'linting',
  'running',
  'building'
];

const PHASE_LABELS: Record<RenpyPhase, string> = {
  idle: '空闲',
  checking: '检查中',
  exporting: '正在生成脚本',
  linting: '正在 Lint',
  running: 'Ren\'Py 已运行',
  building: '正在构建 Windows 版本',
  done: '已完成',
  exited: '预览已退出',
  error: '失败'
};

const ACTION_LABELS: Record<RenpyAction | 'lint', string> = {
  export: '导出 Ren\'Py 工程',
  preview: '原生预览',
  build: '构建 Windows 版本',
  lint: '重新 Lint'
};

function isActivePhase(phase: RenpyPhase | undefined): boolean {
  return !!phase && ACTIVE_PHASES.includes(phase);
}

function errorText(error: unknown): string {
  return (error as Error)?.message || String(error);
}

function shortText(value: string, max = 180): string {
  const normalized = value.replace(/\s+/g, ' ').trim();
  return normalized.length > max ? `${normalized.slice(0, max)}…` : normalized;
}

interface IssueSource {
  label: string;
  chapterTitle: string;
  start: number;
  end: number;
  text: string;
}

function chapterTitleFor(project: Project, paragraphIndex: number): string {
  const chapter = project.novel.chapters.find(item =>
    paragraphIndex >= item.paragraphStartIdx && paragraphIndex < item.paragraphEndIdx
  );
  return chapter?.title?.trim() || '';
}

/**
 * 只根据项目自身段落/场景范围定位问题，不接受来自 IPC 的任意文件或路径。
 * 问题文本仍作为纯文本渲染，避免把脚本片段解释成 HTML。
 */
function locateIssueSource(project: Project, issue: RenpyIssue): IssueSource | null {
  const candidateParagraphId = issue.paragraphId ||
    (/^p-\d+$/.test(issue.resourceId) ? issue.resourceId : '');
  if (candidateParagraphId) {
    const index = project.novel.paragraphs.findIndex(paragraph => paragraph.id === candidateParagraphId);
    if (index >= 0) {
      const paragraph = project.novel.paragraphs[index];
      return {
        label: paragraph.id,
        chapterTitle: chapterTitleFor(project, index),
        start: paragraph.start,
        end: paragraph.end,
        text: shortText(paragraph.text)
      };
    }
  }

  const scene = project.scenes.find(item =>
    issue.resourceId === item.id ||
    issue.resourceId.startsWith(`${item.id}:`) ||
    issue.resourceId.startsWith(`${item.id}/`)
  );
  if (!scene) return null;
  const first = project.novel.paragraphs[scene.paragraphStartIdx];
  const last = project.novel.paragraphs[scene.paragraphEndIdx - 1];
  if (!first) return null;
  return {
    label: last && last.id !== first.id ? `${first.id}–${last.id}` : first.id,
    chapterTitle: chapterTitleFor(project, scene.paragraphStartIdx),
    start: first.start,
    end: (last ?? first).end,
    text: shortText(first.text)
  };
}

function phaseBadgeClass(phase: RenpyPhase): string {
  if (phase === 'error') return 'warn';
  if (isActivePhase(phase)) return 'proposal';
  if (phase === 'done' || phase === 'exited') return 'ok';
  return '';
}

export function RenpyPage({
  project,
  isBrowser,
  onOpenReader,
  onOpenSettings
}: {
  project: Project | null;
  isBrowser: boolean;
  onOpenReader: () => void;
  onOpenSettings: () => void;
}) {
  const [inspection, setInspection] = useState<RenpyInspection | null>(null);
  const [inspectionError, setInspectionError] = useState<string | null>(null);
  const [inspectionLoading, setInspectionLoading] = useState(false);
  const [status, setStatus] = useState<RenpyJobStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [mode, setMode] = useState<RenpyMode>('visual');
  const [fallbackToText, setFallbackToText] = useState(false);
  const operationTokenRef = useRef(0);
  const pendingRef = useRef(false);

  useEffect(() => {
    operationTokenRef.current += 1;
    pendingRef.current = false;
    setInspection(null);
    setInspectionError(null);
    setInspectionLoading(false);
    setStatus(null);
    setStatusError(null);
    setActionError(null);
    setActionNotice(null);
    setPendingAction(null);
    setFallbackToText(false);
  }, [project?.id]);

  // 只读预检：随项目切换重新计算；取消旧请求的结果，不启动 SDK。
  useEffect(() => {
    if (!project) return;
    if (isBrowser || typeof window === 'undefined' || !window.inkscene) {
      setInspectionError('浏览器预览模式不支持本地 Ren\'Py 预检，请使用桌面应用。');
      return;
    }
    let cancelled = false;
    const token = operationTokenRef.current;
    setInspectionLoading(true);
    setInspection(null);
    setInspectionError(null);
    void window.inkscene.renpyInspect(project)
      .then(result => {
        if (cancelled || token !== operationTokenRef.current) return;
        if (!result.ok) {
          setInspectionError(result.error);
          return;
        }
        setInspection(result.data);
      })
      .catch(error => {
        if (cancelled || token !== operationTokenRef.current) return;
        setInspectionError(errorText(error));
      })
      .finally(() => {
        if (!cancelled && token === operationTokenRef.current) setInspectionLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [project, isBrowser]);

  // 状态轮询只读取状态，不会启动任务；项目切换/卸载时清除定时器。
  useEffect(() => {
    if (!project) return;
    if (isBrowser || typeof window === 'undefined' || !window.inkscene) return;
    let cancelled = false;
    let inFlight = false;
    const tick = async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      try {
        const result = await window.inkscene.renpyStatus();
        if (cancelled) return;
        if (!result.ok) {
          setStatusError(result.error);
          return;
        }
        setStatus(result.data);
        setStatusError(null);
      } catch (error) {
        if (!cancelled) setStatusError(errorText(error));
      } finally {
        inFlight = false;
      }
    };
    void tick();
    const timer = window.setInterval(() => void tick(), 2500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [project, isBrowser]);

  const issueSources = useMemo(() => {
    if (!project || !inspection) return new Map<string, IssueSource | null>();
    const sources = new Map<string, IssueSource | null>();
    inspection.issues.forEach((issue, index) => {
      sources.set(`${issue.code}|${issue.resourceId}|${issue.paragraphId}|${index}`, locateIssueSource(project, issue));
    });
    return sources;
  }, [project, inspection]);

  const activeJob = isActivePhase(status?.phase);
  const jobBusy = activeJob || pendingAction !== null;
  const issueCount = inspection?.issueCount ?? 0;
  const hasIssues = issueCount > 0;
  const effectiveMode: RenpyMode = mode === 'text' ||
    (mode === 'visual' && fallbackToText && hasIssues)
    ? 'text'
    : 'visual';
  const statusProjectMismatch = !!(
    project && status?.projectId && status.projectId !== project.id
  );
  const controlsDisabled = !project || isBrowser || jobBusy;

  const begin = async (action: RenpyAction) => {
    if (!project || isBrowser || pendingRef.current) return;
    pendingRef.current = true;
    setPendingAction(action);
    setActionError(null);
    setActionNotice(null);
    const token = operationTokenRef.current;
    const requestedMode = effectiveMode;
    try {
      const result = await window.inkscene.renpyStart(project, action, requestedMode);
      if (token !== operationTokenRef.current) return;
      if (!result.ok) {
        setActionError(result.error);
        return;
      }
      setStatus(result.data);
      setStatusError(null);
      setActionNotice(
        `${ACTION_LABELS[action]}已启动，使用${requestedMode === 'text' ? '纯文本' : '画面'}模式。` +
        (action === 'preview' ? ' Ren\'Py 会在自己的窗口中运行，关闭窗口后状态会更新。' : '')
      );
    } catch (error) {
      if (token === operationTokenRef.current) setActionError(errorText(error));
    } finally {
      if (token === operationTokenRef.current) {
        pendingRef.current = false;
        setPendingAction(null);
      }
    }
  };

  const relint = async () => {
    if (!project || isBrowser || pendingRef.current) return;
    pendingRef.current = true;
    setPendingAction('lint');
    setActionError(null);
    setActionNotice(null);
    const token = operationTokenRef.current;
    try {
      const result = await window.inkscene.renpyRelint();
      if (token !== operationTokenRef.current) return;
      if (!result.ok) {
        setActionError(result.error);
        return;
      }
      setStatus(result.data);
      setStatusError(null);
      setActionNotice('已重新 Lint 上一次由 2VN 生成的输出。');
    } catch (error) {
      if (token === operationTokenRef.current) setActionError(errorText(error));
    } finally {
      if (token === operationTokenRef.current) {
        pendingRef.current = false;
        setPendingAction(null);
      }
    }
  };

  const reveal = async (kind: 'output' | 'log') => {
    if (!project || isBrowser || pendingRef.current) return;
    pendingRef.current = true;
    setPendingAction(`reveal-${kind}`);
    setActionError(null);
    setActionNotice(null);
    const token = operationTokenRef.current;
    try {
      const result = await window.inkscene.renpyReveal(kind);
      if (token !== operationTokenRef.current) return;
      if (!result.ok) setActionError(result.error);
    } catch (error) {
      if (token === operationTokenRef.current) setActionError(errorText(error));
    } finally {
      if (token === operationTokenRef.current) {
        pendingRef.current = false;
        setPendingAction(null);
      }
    }
  };

  return (
    <div className="page renpy-page" data-testid="renpy-page">
      <div className="page-header">
        <h1>Ren'Py 工作区</h1>
        <p className="page-desc">
          用当前项目生成 Ren'Py 工程、在原生引擎中预览，或构建 Windows 版本。此页面不会调用任何 AI 生成服务。
        </p>
      </div>

      {!project && (
        <div className="reading-notice">
          请先打开或创建项目。Ren'Py 工作区只操作当前项目快照。
        </div>
      )}

      {project && (
        <>
          <section className="reading-prep-panel" data-testid="renpy-project-summary">
            <div className="reading-prep-copy">
              <h2>{project.name}</h2>
              <p className="muted">
                {project.novel.paragraphs.length} 段原文 · {project.novel.chapters.length} 章 ·
                阅读进度 {Math.min(project.readingProgress.paragraphIdx + 1, project.novel.paragraphs.length)} / {project.novel.paragraphs.length}
              </p>
              <div className="reading-badges" style={{ marginTop: 8 }}>
                <span className="reading-badge">当前项目快照</span>
                {inspection && (
                  <>
                    <span className="reading-badge">{inspection.paragraphCount} 段</span>
                    <span className="reading-badge">{inspection.chapterCount} 章</span>
                    <span className="reading-badge">{inspection.assetCount} 个素材</span>
                    <span className={`reading-badge ${hasIssues ? 'warn' : 'ok'}`}>
                      {hasIssues ? `${inspection.issueCount} 个问题` : '预检通过'}
                    </span>
                  </>
                )}
              </div>
            </div>
            <div className="reading-prep-actions">
              <button
                className="btn btn-ghost"
                data-testid="renpy-quick-preview-reader"
                onClick={onOpenReader}
              >
                {isBrowser ? '预览原文片段' : '在 2VN 中试读'}
              </button>
              <button className="btn btn-ghost" onClick={onOpenSettings}>
                引擎设置
              </button>
            </div>
          </section>

          <section className="reading-review-section" data-testid="renpy-inspection">
            <div className="reading-section-heading">
              <div>
                <h2>项目预检</h2>
                <p className="muted">
                  只读汇总。问题会列出代码、资源 ID、段落 ID 与对应原文范围；主进程在导出时还会再次校验。
                </p>
              </div>
              {inspectionLoading && <span className="reading-badge proposal">预检中…</span>}
            </div>
            {inspectionError && (
              <div className="workflow-errors" data-testid="renpy-inspection-error">{inspectionError}</div>
            )}
            {!inspectionLoading && !inspectionError && !inspection && (
              <p className="muted">等待预检结果。</p>
            )}
            {inspection && (
              <>
                <div className="reading-style-grid">
                  <div className="reading-field">
                    <span className="reading-field-label">段落</span>
                    <span className="reading-field-value">{inspection.paragraphCount}</span>
                  </div>
                  <div className="reading-field">
                    <span className="reading-field-label">章节</span>
                    <span className="reading-field-value">{inspection.chapterCount}</span>
                  </div>
                  <div className="reading-field">
                    <span className="reading-field-label">可用素材</span>
                    <span className="reading-field-value">{inspection.assetCount}</span>
                  </div>
                  <div className="reading-field">
                    <span className="reading-field-label">问题</span>
                    <span className="reading-field-value">{inspection.issueCount}</span>
                  </div>
                </div>

                {hasIssues && (
                  <div className="reading-notice" data-testid="renpy-missing-warning">
                    <b>预检发现 {inspection.issueCount} 个问题。</b>
                    <span className="muted">
                      {' '}缺失背景使用中性占位，其他素材按已审核的可用资源显示，原文仍可完整阅读。
                    </span>
                  </div>
                )}

                {inspection.issues.length === 0 ? (
                  <p className="muted">没有发现导出问题。</p>
                ) : (
                  <div data-testid="renpy-issue-list">
                    {inspection.issues.length < inspection.issueCount && (
                      <p className="muted">
                        仅显示前 {inspection.issues.length} 条，共 {inspection.issueCount} 个问题。
                      </p>
                    )}
                    {inspection.issues.map((issue, index) => {
                      const source = issueSources.get(
                        `${issue.code}|${issue.resourceId}|${issue.paragraphId}|${index}`
                      ) ?? null;
                      return (
                        <div
                          key={`${issue.code}-${issue.resourceId}-${issue.paragraphId}-${index}`}
                          className="workflow-summary"
                          style={{ marginTop: 8 }}
                        >
                          <div><strong>问题代码：</strong>{issue.code || '—'}</div>
                          <div><strong>资源 ID：</strong>{issue.resourceId || '—'}</div>
                          <div><strong>段落 ID：</strong>{issue.paragraphId || '—'}</div>
                          <div><strong>说明：</strong>{issue.message || '—'}</div>
                          {source ? (
                            <>
                              <div>
                                <strong>原文范围：</strong>
                                {source.chapterTitle ? `${source.chapterTitle} · ` : ''}
                                {source.label} [{source.start}, {source.end})
                              </div>
                              <div className="reading-source-line" style={{ whiteSpace: 'pre-wrap' }}>
                                {source.text || '（空段落）'}
                              </div>
                            </>
                          ) : (
                            <div className="reading-source-line">
                              未找到可对应到当前项目段落的原文范围。
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </section>

          <section className="reading-review-section" data-testid="renpy-controls">
            <div className="reading-section-heading">
              <div>
                <h2>导出与运行</h2>
                <p className="muted">
                  任务只会在你点击下方按钮后开始；页面加载、状态轮询和项目切换都不会启动 SDK。
                </p>
              </div>
              {status && (
                <span className={`reading-badge ${phaseBadgeClass(status.phase)}`}>
                  {PHASE_LABELS[status.phase] || status.phase}
                </span>
              )}
            </div>

            {isBrowser && (
              <div className="reading-notice">
                浏览器预览模式不支持本地 Ren'Py 任务。请在桌面应用中使用导出、预览和构建。
              </div>
            )}

            {statusProjectMismatch && (
              <div className="reading-notice" data-testid="renpy-status-other-project">
                当前状态属于另一个项目（{status?.projectId}）。本项目不会复用该输出；请等待现有任务结束或在其项目页面查看。
              </div>
            )}

            <div className="form-grid">
              <div className="form-item full">
                <label>画面模式（明确选择）</label>
                <label className="checkbox-inline">
                  <input
                    type="radio"
                    name="renpy-mode"
                    checked={mode === 'visual'}
                    disabled={jobBusy || isBrowser}
                    onChange={() => setMode('visual')}
                  />
                  画面模式：使用当前可读、已审核且与版本匹配的素材。缺失素材时主进程会阻止，不会自动降级。
                </label>
                <label className="checkbox-inline">
                  <input
                    type="radio"
                    name="renpy-mode"
                    checked={mode === 'text'}
                    disabled={jobBusy || isBrowser}
                    onChange={() => setMode('text')}
                  />
                  纯文本模式：保留全部原文和有依据的对白标注。
                </label>
                <label className="checkbox-inline">
                  <input
                    type="checkbox"
                    checked={fallbackToText}
                    data-testid="renpy-text-fallback"
                    disabled={mode === 'text' || jobBusy || isBrowser}
                    onChange={event => setFallbackToText(event.target.checked)}
                  />
                  预检发现素材问题时，改用纯文本模式。
                </label>
                <div className="reading-badges" style={{ marginTop: 8 }}>
                  <span className={`reading-badge ${effectiveMode === 'text' ? 'warn' : ''}`} data-testid="renpy-effective-mode">
                    本次将使用：{effectiveMode === 'text' ? '纯文本' : '画面'}
                  </span>
                  {mode === 'visual' && fallbackToText && !hasIssues && (
                    <span className="muted">预检无问题，因此仍使用画面模式。</span>
                  )}
                </div>
              </div>

              <div className="form-item full">
                <label>任务操作</label>
                <div className="settings-actions" style={{ marginTop: 0, flexWrap: 'wrap' }}>
                  <button
                    className="btn btn-accent"
                    data-testid="renpy-start-export"
                    onClick={() => void begin('export')}
                    disabled={controlsDisabled}
                  >
                    {pendingAction === 'export' ? '提交中…' : '导出 Ren\'Py 工程'}
                  </button>
                  <button
                    className="btn"
                    data-testid="renpy-start-preview"
                    onClick={() => void begin('preview')}
                    disabled={controlsDisabled}
                  >
                    {pendingAction === 'preview' ? '启动中…' : '原生预览'}
                  </button>
                  <button
                    className="btn"
                    data-testid="renpy-start-build"
                    onClick={() => void begin('build')}
                    disabled={controlsDisabled}
                  >
                    {pendingAction === 'build' ? '构建中…' : '构建 Windows 版本'}
                  </button>
                  <button
                    className="btn btn-ghost"
                    data-testid="renpy-relint"
                    onClick={() => void relint()}
                    disabled={controlsDisabled}
                  >
                    {pendingAction === 'lint' ? 'Lint 中…' : '重新 Lint'}
                  </button>
                </div>
                <p className="form-hint">
                  SDK 与默认导出目录来自主进程保存的设置；未设置时主进程可弹出目录选择器。
                  预览会在 Ren'Py 自己的窗口中运行，不会嵌入 2VN 阅读器。重新 Lint 只验证上一次 2VN 生成的输出。
                </p>
              </div>
            </div>

            {actionError && (
              <div className="workflow-errors" data-testid="renpy-action-error">{actionError}</div>
            )}
            {actionNotice && <p className="workflow-notice" data-testid="renpy-action-notice">{actionNotice}</p>}
            {statusError && !status && (
              <div className="workflow-errors" data-testid="renpy-status-error">{statusError}</div>
            )}

            <div className="workflow-summary" style={{ marginTop: 14 }} data-testid="renpy-status">
              {!status && <p className="muted">尚未收到任务状态。</p>}
              {status && (
                <>
                  <div><strong>状态：</strong>{PHASE_LABELS[status.phase] || status.phase}</div>
                  {status.action && <div><strong>最近操作：</strong>{ACTION_LABELS[status.action] || status.action}</div>}
                  {status.projectId && <div><strong>项目 ID：</strong>{status.projectId}</div>}
                  {status.sdkVersion && <div><strong>SDK：</strong>Ren'Py {status.sdkVersion}</div>}
                  <div><strong>消息：</strong>{status.message || '—'}</div>
                  {status.detail && (
                    <pre className="prompt-preview" style={{ marginTop: 6 }}>{status.detail}</pre>
                  )}
                  {status.warnings && status.warnings.length > 0 && (
                    <div>
                      <strong>警告：</strong>
                      {status.warnings.map((warning, index) => (
                        <div key={index} className="reading-source-line">· {warning}</div>
                      ))}
                    </div>
                  )}
                  {status.outputDir && (
                    <div style={{ wordBreak: 'break-all' }}>
                      <strong>输出目录：</strong>{status.outputDir}
                    </div>
                  )}
                  {status.logPath && (
                    <div style={{ wordBreak: 'break-all' }}>
                      <strong>日志：</strong>{status.logPath}
                    </div>
                  )}
                  {statusError && <div className="reading-source-line">状态刷新错误：{statusError}</div>}
                  <div className="settings-actions" style={{ marginTop: 10, flexWrap: 'wrap' }}>
                    <button
                      className="btn btn-ghost"
                      data-testid="renpy-reveal-output"
                      onClick={() => void reveal('output')}
                      disabled={!status.outputDir || jobBusy || isBrowser}
                    >
                      在文件夹中显示输出
                    </button>
                    <button
                      className="btn btn-ghost"
                      data-testid="renpy-reveal-log"
                      onClick={() => void reveal('log')}
                      disabled={!status.logPath || jobBusy || isBrowser}
                    >
                      在文件夹中显示日志
                    </button>
                  </div>
                </>
              )}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
