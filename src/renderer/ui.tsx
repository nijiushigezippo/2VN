import React from 'react';
import type { ReviewStatus, VisualAsset } from '@shared/schema';
import { REVIEW_STATUS_LABELS, type AssetReview } from './visual-helpers';

export function ReviewBadge({ status }: { status: ReviewStatus }) {
  return <span className={`status-badge status-${status}`}>{REVIEW_STATUS_LABELS[status]}</span>;
}

export function AssetToneBadge({ review }: { review: AssetReview }) {
  return <span className={`asset-tone asset-tone-${review.tone}`}>{review.label}</span>;
}

export function GateNotice({ reason, children }: { reason: string | null; children?: React.ReactNode }) {
  if (!reason && !children) return null;
  return (
    <div className="gate-notice">
      {reason && <div className="gate-reason">⚠ {reason}</div>}
      {children}
    </div>
  );
}

export function StepHeader({
  step,
  title,
  description,
  done,
  children
}: {
  step: number;
  title: string;
  description: string;
  done?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <div className="step-header">
      <div className={`step-index ${done ? 'done' : ''}`}>{done ? '✓' : step}</div>
      <div className="step-heading">
        <h3>{title}</h3>
        <p className="muted">{description}</p>
      </div>
      {children && <div className="step-actions">{children}</div>}
    </div>
  );
}

export function AssetMetaDetails({ asset, label = '图片元数据与生成提示词' }: { asset: VisualAsset; label?: string }) {
  if (!asset.meta) {
    return (
      <details className="advanced-details">
        <summary>{label}（旧版图片，无元数据）</summary>
        <div className="meta-grid">
          <span>状态</span><span>旧版图片，无审核记录</span>
          <span>说明</span><span>是否采用取决于当前项目和素材状态。</span>
        </div>
      </details>
    );
  }
  const meta = asset.meta;
  return (
    <details className="advanced-details">
      <summary>{label}</summary>
      <div className="meta-grid">
        <span>图片 ID</span><span>{meta.id}</span>
        <span>类型</span><span>{meta.kind}</span>
        <span>审核状态</span><span>{REVIEW_STATUS_LABELS[meta.status]}</span>
        <span>风格版本</span><span>v{meta.styleVersion}</span>
        <span>设计版本</span><span>v{meta.designVersion}</span>
        {meta.promptVersion !== undefined && <><span>场景提示词版本</span><span>v{meta.promptVersion}</span></>}
        <span>提示词模板</span><span>{meta.promptTemplateVersion ?? '旧版或外部导入'}</span>
        <span>基准 ID</span><span>{meta.baseId ?? '—'}</span>
        <span>参考 ID</span><span>{meta.referenceId ?? '—'}</span>
        <span>生成时间</span><span>{meta.createdAt ? new Date(meta.createdAt).toLocaleString() : '—'}</span>
      </div>
      {meta.prompt && (
        <div className="meta-prompt">
          <div className="meta-prompt-title">生成时使用的完整提示词</div>
          <pre>{meta.prompt}</pre>
        </div>
      )}
    </details>
  );
}

export function AdvancedDetails({ summary, children }: { summary: string; children: React.ReactNode }) {
  return (
    <details className="advanced-details">
      <summary>{summary}</summary>
      <div className="advanced-body">{children}</div>
    </details>
  );
}
