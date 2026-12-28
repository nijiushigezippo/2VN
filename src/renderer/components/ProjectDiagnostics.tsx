import React, { useEffect, useMemo, useState } from 'react';
import type { Project } from '@shared/schema';
import type { BackgroundRequestMetrics, ImageRequestDiagnostic } from '@shared/bridge';
import { getBackgroundIdentityIndex } from '@shared/background-reuse';
import { getReadableSceneImage } from '@shared/visual-workflow';
import { APP_VERSION } from '@shared/constants';
import { AdvancedDetails } from '../ui';

function MetaItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="meta-item">
      <div className="meta-label">{label}</div>
      <div className="meta-value">{value}</div>
    </div>
  );
}


export function ProjectDiagnostics({ project, sceneRevisits }: { project: Project; sceneRevisits: number }) {
  const [metrics, setMetrics] = useState<BackgroundRequestMetrics | null>(null);
  const [diagnostics, setDiagnostics] = useState<ImageRequestDiagnostic[]>([]);
  const identities = useMemo(() => getBackgroundIdentityIndex(project), [project.scenes, project.visualStyle, project.novel]);
  const scenesWithBackground = project.scenes.filter(scene => scene.type === 'background');
  const ready = scenesWithBackground.map(scene => getReadableSceneImage(project, scene))
    .filter(asset => !!asset && asset.meta?.status === 'approved');
  const bound = ready.filter(asset => !!asset?.meta?.reusedFromSceneId).length;
  const locations = new Set(identities.map(item => item.locationId));
  const variants = new Set(identities.map(item => item.variantId));

  useEffect(() => {
    let present = true;
    if (typeof window.inkscene?.getBackgroundMetrics === 'function') {
      void window.inkscene.getBackgroundMetrics(project.id).then(result => {
        if (present && result.ok) setMetrics(result.data);
      }).catch(() => {});
    }
    if (typeof window.inkscene?.getImageDiagnostics === 'function') {
      void window.inkscene.getImageDiagnostics(project.id).then(result => {
        if (present) setDiagnostics(result.ok ? result.data : []);
      }).catch(() => {});
    }
    return () => { present = false; };
  }, [project.id, project.scenes, project.characters]);

  const windows = project.storyState?.windows ?? [];
  const calls = windows.flatMap(w => w.reports.map(r => ({
    start: w.start + 1, end: w.end, stage: r.stage, status: r.status, requests: r.requests
  })));
  const exportLog = () => {
    // Keep prompts, model output, credentials, paths and original text out of shared diagnostics.
    const data = JSON.stringify({ version: APP_VERSION, paragraphs: project.novel.paragraphs.length,
      characters: project.characters.length, scenes: project.scenes.length, calls, metrics,
      images: diagnostics.map(({ requestId, targetId }) => ({ requestId, targetId })) }, null, 2);
    const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
    const link = document.createElement('a');
    link.download = '2VN-diagnostics-' + Date.now() + '.json';
    link.href = url;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };
  return <div className="diagnostic-tools">
    <button className="btn btn-ghost" onClick={exportLog}>导出运行摘要</button>
    <span className="muted">仅包含统计与任务标识，省略正文、提示词和密钥。</span>
    <AdvancedDetails summary="模型调用记录">
      {!calls.length && <p className="muted">暂无处理记录</p>}
      {calls.map((c, i) => <p key={i}>第 {c.start}–{c.end} 段 · {c.stage} · {c.status} · {c.requests} 次请求</p>)}
    </AdvancedDetails>
      <AdvancedDetails summary="资源优化统计">
        <div className="scene-meta-grid">
          <MetaItem label="剧情场景" value={String(scenesWithBackground.length)} />
          <MetaItem label="已识别地点" value={String(locations.size)} />
          <MetaItem label="背景视觉版本" value={String(variants.size)} />
          <MetaItem label="同地点附加视觉版本" value={String(Math.max(0, variants.size - locations.size))} />
          <MetaItem label="可读的独立背景" value={String(new Set(ready.map(asset => asset?.dataUrl)).size)} />
          <MetaItem label="项目复用关联" value={`${bound} 处 · ${ready.length ? (bound * 100 / ready.length).toFixed(1) : '0.0'}%`} />
          <MetaItem label="本次会话再次到访已有场景" value={String(sceneRevisits)} />
          {metrics && <>
            <MetaItem label="本次启动 ComfyUI 提交" value={String(metrics.comfyRequests)} />
            <MetaItem label="本次启动新生成" value={String(metrics.generated)} />
            <MetaItem label="后端缓存命中" value={String(metrics.reused)} />
            <MetaItem label="命中当前场景已有背景" value={String(metrics.sameScene)} />
            <MetaItem label="生成中合并" value={String(metrics.joined)} />
            <MetaItem label="主动重画" value={String(metrics.forced)} />
            <MetaItem label="生成失败" value={String(metrics.failed)} />
          </>}
        </div>
      </AdvancedDetails>
      {diagnostics.length > 0 && <AdvancedDetails summary="本次会话生图诊断">
        {diagnostics.map((event, index) => <details key={`${event.requestId}-${index}`}>
          <summary>{event.targetId} · {event.requestId}</summary>
          <pre className="prompt-preview">{JSON.stringify(event.details, null, 2)}</pre>
        </details>)}
      </AdvancedDetails>}


  </div>;
}
