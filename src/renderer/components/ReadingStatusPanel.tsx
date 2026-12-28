import type { ReadingMode } from '@shared/schema';
import React, { useState } from 'react';
import { PreparationTiming } from './PreparationTiming';
import type { ReadingPreparationProgressEvent } from '../reading-flow-api';
import { formatPreparedRange, prepProgressText, prepStageLabel, type ReadingPlan } from '../reading';
import type { PreparationUiState } from '../pages/ReadingSetupPage';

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
  zone?: import('../reading-tasks').WorkZone;
  phase: string;
  succeeded: number;
  failures: AssetFailure[];
}

export function ReadingStatusPanel({
  mode,
  taskStatus,
  plan,
  planApproved,
  totalParagraphs,
  preparation,
  preparationProgress,
  assets,
  imageConfigured,
  textConfigured,
  isDemo,
  backgroundDiagnostic,
  onPause,
  onResume,
  onRetryFailed,
  onRetryPreparation,
  onCancelPreparation,
  onOpenSettings,
  onOpenAdjustment,
  canRedrawScene = false,
  canRedrawCharacter = false,
  onRedrawScene,
  onRedrawCharacter,
  onSetAutoContinue
}: {
  mode?: ReadingMode;
  taskStatus?: string;
  plan: ReadingPlan;
  planApproved: boolean;
  totalParagraphs: number;
  preparation: PreparationUiState;
  preparationProgress: ReadingPreparationProgressEvent | null;
  assets: AssetPipelineState;
  imageConfigured: boolean;
  textConfigured: boolean;
  isDemo: boolean;
  backgroundDiagnostic?: string | null;
  onPause: () => void;
  onResume: () => void;
  onRetryFailed: () => void;
  onRetryPreparation: () => void;
  onCancelPreparation: () => void;
  onOpenSettings: () => void;
  onOpenAdjustment: () => void;
  canRedrawScene?: boolean;
  canRedrawCharacter?: boolean;
  onRedrawScene?: () => void;
  onRedrawCharacter?: () => void;
  onSetAutoContinue: (value: boolean) => void;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const showsAutomatic = plan.status === 'approved' || plan.status === 'draft';
  const failedCount = assets.failures.length;

  if (collapsed) {
    return (
      <button className="reader-status-toggle" onClick={() => setCollapsed(false)} title="展开生成状态">
        {plan.paused ? '⏸' : assets.running || preparation.running ? '⚙' : '📖'}
        {failedCount > 0 ? ' ⚠' : ''}
      </button>
    );
  }

  return (
    <aside className="reader-status-panel" aria-label="阅读与生成状态">
      <div className="reader-status-head">
        <div>
          <strong>阅读状态</strong>
          <span className="muted"> 原文始终可读</span>
        </div>
        <button className="reader-status-collapse" onClick={() => setCollapsed(true)} title="收起">−</button>
      </div>

      {isDemo && (
        <div className="reader-status-line muted">演示项目：不会自动访问模型服务。</div>
      )}

      {!isDemo && (
        <div className="reader-status-line">
          <span>已准备 {formatPreparedRange(plan, totalParagraphs)}</span>
        </div>
      )}

      {planApproved && !!plan.deferredSceneIds?.length && <div className="reader-status-warn">
        {plan.deferredSceneIds.length} 张画面暂缓作画，符合条件的提示词会自动修复。
        <button className="link-button" onClick={onOpenAdjustment}>查看并修复</button>
      </div>}
      {backgroundDiagnostic && <details className="reader-status-line muted">
        <summary>背景诊断</summary>
        <span>{backgroundDiagnostic}</span>
      </details>}

      {showsAutomatic && (
        <div className="reader-status-line">
          <span className={`reading-badge ${planApproved ? 'ok' : plan.status === 'approved' ? 'warn' : ''}`}>
            {plan.status === 'approved' && !planApproved
              ? '设置已修改，需重新确认'
              : planApproved && plan.paused
                ? '自动生成已暂停'
                : planApproved
                  ? '阅读计划已确认'
                  : '等待确认阅读计划'}
          </span>
        </div>
      )}

      {preparation.running && (
        <div className="reader-status-progress">
          <div className="reader-status-progress-head">
            <span>{preparationProgress?.retry
              ? `正在自动重试（${preparationProgress.retry.attempt}/${preparationProgress.retry.limit}）`
              : prepStageLabel(preparationProgress?.stage)}</span>
            <button className="btn btn-ghost btn-mini" onClick={onCancelPreparation}>取消</button>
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
          <div className="muted">{prepProgressText(preparationProgress) || '正在准备…'}</div>
          <PreparationTiming progress={preparationProgress} />
        </div>
      )}

      {preparation.error && !preparation.running && (
        <div className="reader-status-error">
          <span>准备未完成：{preparation.error}</span>
          <button className="btn btn-ghost btn-mini" onClick={onRetryPreparation}>重试准备</button>
        </div>
      )}

      {planApproved && !imageConfigured && (
        <div className="reader-status-warn">
          文生图尚未启用或配置未完整，已有图片可继续使用。
          <button className="link-button" onClick={onOpenSettings}>前往设置</button>
        </div>
      )}

      {planApproved && taskStatus && <div className="reader-status-line muted">{taskStatus}</div>}
      {assets.running && (
        <div className="reader-status-progress">
          <div className="reader-status-progress-head">
            <span>正在生成：{assets.currentLabel || '画面'}</span>
            <span className="muted">{assets.phase || '准备中'}</span>
          </div>
          <div className="reader-status-line muted">
            已自动采用 {assets.succeeded} 张。生成期间可继续阅读、翻页或调整进度。
          </div>
        </div>
      )}

      {failedCount > 0 && (
        <div className="reader-status-error">
          <span>{failedCount} 项生成失败；已生成的图片和原文均保留。</span>
          {failedCount === 1 ? (
            <div className="reader-asset-failures">
              <strong>{assets.failures[0].label}</strong> · {assets.failures[0].error}
            </div>
          ) : (
            <details className="reader-asset-failures">
              <summary>查看失败原因</summary>
              <ul>
                {assets.failures.map(item => <li key={item.key}><strong>{item.label}</strong> · {item.error}</li>)}
              </ul>
            </details>
          )}
          <button className="btn btn-ghost btn-mini" onClick={onRetryFailed} disabled={!planApproved}>重试失败项</button>
        </div>
      )}

      {planApproved && (
        <div className="reader-status-controls">
          {plan.paused ? (
            <button className="btn btn-accent btn-mini" onClick={onResume}>继续自动生成</button>
          ) : (
            <button className="btn btn-ghost btn-mini" onClick={onPause}>暂停自动生成</button>
          )}
          <button className="btn btn-ghost btn-mini" onClick={onOpenSettings}>设置</button>
          <button className="btn btn-ghost btn-mini" onClick={onOpenAdjustment}>作品编辑</button>
          {canRedrawScene && <button className="btn btn-ghost btn-mini" disabled={!planApproved || plan.paused} onClick={onRedrawScene}>重画当前场景</button>}
          {canRedrawCharacter && <button className="btn btn-ghost btn-mini" disabled={!planApproved || plan.paused} onClick={onRedrawCharacter}>重画当前角色</button>}
        </div>
      )}

      {planApproved && mode !== 'production' && (
        <label className="reader-status-line checkbox-line">
          <input
            type="checkbox"
            checked={plan.autoContinue}
            onChange={event => onSetAutoContinue(event.target.checked)}
          />
          {mode === 'continuous' ? '后台持续分析全文' : '后文自动准备并继续作画'}
        </label>
      )}

      {!planApproved && !preparation.running && (
        <div className="reader-status-controls">
          {!textConfigured && <button className="btn btn-ghost btn-mini" onClick={onOpenSettings}>配置文本模型</button>}
          <button className="btn btn-ghost btn-mini" onClick={onOpenAdjustment}>作品编辑</button>
        </div>
      )}
    </aside>
  );
}
