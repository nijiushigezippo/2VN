import React, { useEffect, useMemo, useState } from 'react';
import type { AppSettings, Project, SceneAssetIssueType, ScenePromptStatus } from '@shared/schema';
import type { ImageTarget } from '@shared/bridge';
import { getBackgroundIdentityIndex } from '@shared/background-reuse';
import { buildImagePrompt, getSceneAssetBlockReason, getReadableSceneImage, getScenePromptBlockReason } from '@shared/visual-workflow';
import { SCENE_ASSET_ISSUE_LABELS, sceneAssetIssue, sceneReusesAsset } from '@shared/scene-asset-quality';
import { buildEnvironmentPrompt, ENVIRONMENT_FIELD_LABELS, isSceneBackgroundPlanReady, sceneEnvironmentOf } from '@shared/scene-environment';
import { AdvancedDetails, AssetMetaDetails, GateNotice, ReviewBadge } from '../ui';
import { combinedGate, styleGateReason, targetGateReason } from '../visual-helpers';
import { BackgroundRevealReview } from '../components/BackgroundRevealReview';
import type { VisualFactInput } from '@shared/background-presentation';

function MetaItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="meta-item">
      <div className="meta-label">{label}</div>
      <div className="meta-value">{value}</div>
    </div>
  );
}

function safeScenePrompt(project: Project, id: string) {
  try {
    return buildImagePrompt(project, { type: 'scene', id });
  } catch {
    return null;
  }
}

export function ScenesPage({
  project,
  settings,
  onUpdatePrompt,
  onSetStatus,
  onSetLocation,
  initialId,
  onGenerate,
  onImport,
  onConfirm,
  onReviewReveal,
  onCreateCg,
  onReportIssue,
  onOpenStyle,
  busy,
  isBrowser
}: {
  project: Project;
  settings: AppSettings | null;
  onUpdatePrompt: (id: string, prompt: string) => void;
  onSetStatus: (id: string, status: ScenePromptStatus) => void;
  onSetLocation: (id: string, donorId: string | null) => void;
  initialId?: string;
  onGenerate: (id: string, target: ImageTarget) => void;
  onImport: (id: string) => void;
  onConfirm: (id: string) => void;
  onReviewReveal: (id: string, assetId: string, facts: VisualFactInput[], pending: boolean) => boolean;
  onCreateCg: (paragraphIndex: number) => string | null;
  onReportIssue: (id: string, type: SceneAssetIssueType, note: string) => boolean;
  onOpenStyle: () => void;
  busy: boolean;
  isBrowser: boolean;
}) {
  const [selectedId, setSelectedId] = useState(initialId ?? project.scenes[0]?.id ?? null);
  const [locationChoice, setLocationChoice] = useState('');
  const [issueType, setIssueType] = useState<SceneAssetIssueType>('ui_contamination');
  const [issueNote, setIssueNote] = useState('');
  const [reportResult, setReportResult] = useState('');
  const [cgParagraph, setCgParagraph] = useState<number | null>(null);
  const identities = useMemo(() => getBackgroundIdentityIndex(project), [project.scenes, project.visualStyle, project.novel, project.worldBible]);
  useEffect(() => { setLocationChoice(''); setIssueNote(''); setReportResult(''); setCgParagraph(null); }, [selectedId, project.id]);

  useEffect(() => {
    if (!project.scenes.some(s => s.id === selectedId) && project.scenes.length > 0) setSelectedId(project.scenes[0].id);
  }, [project.scenes, selectedId]);

  const selected = project.scenes.find(scene => scene.id === selectedId) || null;
  const isCg = selected?.type === 'illustration';
  const preview = selected ? safeScenePrompt(project, selected.id) : null;
  const marked = selected?.imageArchive.flatMap(image => {
    const issue = sceneAssetIssue(project, image);
    return issue ? [{ image, issue }] : [];
  }) ?? [];
  const identity = identities.find(item => item.sceneId === selectedId);
  const candidates = identities.filter((item, index) => item.sceneId !== selectedId &&
    item.locationId !== identity?.locationId && identities.findIndex(entry => entry.locationId === item.locationId) === index);
  const selectedEnvironment = selected ? sceneEnvironmentOf(selected) : null;
  const environmentReady = selected ? isSceneBackgroundPlanReady(project, selected) : false;
  const promptProblem = selected ? getScenePromptBlockReason(project, selected.id) : null;
  const environmentPrompt = !isCg && environmentReady && selectedEnvironment
    ? buildEnvironmentPrompt(selectedEnvironment) : null;
  const confirmReason = selected ? getSceneAssetBlockReason(project, selected) : '请先选择场景。';
  const sceneReviewLabel = selected?.image ? !selected.image.meta ? '旧版图片 · 无审核记录'
    : confirmReason ? '已过期或审核未完成' : selected.image.meta.status === 'approved' ? '已确认' : '候选待确认' : '未生成';

  const styleReason = styleGateReason(project);
  const providerReason = settings?.imageProvider.enabled
    ? null
    : '图像生成未启用。请到“设置”勾选“启用图像生成”，并配置文生图或本地 ComfyUI。';
  const browserReason = isBrowser ? '浏览器预览模式不能调用本地图像生成。请使用桌面应用。' : null;
  const generationGate = combinedGate(
    selected ? targetGateReason(project, { type: 'scene', id: selected.id }) : null,
    providerReason,
    browserReason
  );

  const statusLabel = (status: ScenePromptStatus) => ({
    unreviewed: '待审核', approved: '已批准', rejected: '已拒绝', edited: '已编辑'
  } as Record<string, string>)[status];

  return (
    <div className="page scenes-page">
      <div className="page-header">
          <h1>场景与剧情 CG</h1>
          <p className="page-desc">背景使用环境构图。剧情 CG 可以包含人物和剧情动作。姓名框、对白和操作控件由阅读器显示。</p>
      </div>

      <div className="scene-global-style">
        <div>
          <span className="muted">全书风格：</span>
          <ReviewBadge status={project.visualStyle.status} />
          <span className="muted">风格 v{project.visualStyle.version}</span>
          <span className="style-summary">渲染：{project.visualStyle.rendering || '未填写'}</span>
        </div>
        <button className="btn btn-ghost" onClick={onOpenStyle}>审阅全书风格</button>
      </div>
      <GateNotice reason={styleReason} />
      <div className="scenes-layout">
        <div className="scenes-list">
          <h3>场景列表 ({project.scenes.length})</h3>
          {project.scenes.length === 0 && <p className="muted">暂无场景，请先分析小说。</p>}
          {project.scenes.map(scene => (
            <div key={scene.id} className={`scene-list-item ${selectedId === scene.id ? 'active' : ''}`}
              onClick={() => setSelectedId(scene.id)}>
              <div className="scene-thumb">
                {scene.image ? <img src={scene.image.dataUrl} alt="" />
                  : <span className="scene-thumb-placeholder">{scene.type === 'illustration' ? '插' : '景'}</span>}
              </div>
              <div className="scene-list-info">
                <div className="scene-list-title">{scene.summary || scene.id}</div>
                <div className="scene-list-meta">
                  <span className={`status-badge status-${scene.promptStatus}`}>{statusLabel(scene.promptStatus)}</span>
                  <span className="muted">段落 {scene.paragraphStartIdx}-{scene.paragraphEndIdx}</span>
                </div>
              </div>
            </div>
          ))}
        </div>

        {selected && (
          <div className="scene-detail">
            <div className="scene-image-section">
              <div className="scene-frame">
                {selected.image
                  ? <img src={selected.image.dataUrl} alt={selected.summary} />
                  : <div className="scene-placeholder">
                      <div>{selected.type === 'illustration' ? '插画' : '背景'} 预览区</div>
                      <span className="muted">批准提示词与全书风格后生成</span>
                    </div>
                }
              </div>
              <div className="scene-type-toggle">
                <span className="status-badge">图片：{sceneReviewLabel}</span>
                <span className="muted">类型：</span>
                <span className={`type-tag ${selected.type === 'background' ? 'active' : ''}`}>背景</span>
                <span className={`type-tag ${selected.type === 'illustration' ? 'active' : ''}`}>插画</span>
              </div>
              <div className="portrait-actions">
                <button className="btn btn-accent" onClick={() => onConfirm(selected.id)} disabled={busy || !!confirmReason}
                  title={confirmReason ?? '确认后用于阅读器'}>确认场景图片</button>
                <button className="btn" onClick={() => onImport(selected.id)} disabled={busy || isBrowser}
                  title={isBrowser ? '浏览器预览模式不支持选择本地图片' : '从本地导入场景图片'}>
                  导入图片
                </button>
                <button className="btn btn-accent"
                  onClick={() => onGenerate(selected.id, { type: 'scene', id: selected.id })}
                  disabled={busy || !!generationGate} title={generationGate ?? '生成场景图片'}>
                  {selected.imageReplacementReviewRequired ? '重画候选图' : '生成图片'}
                </button>
              </div>
              <GateNotice reason={generationGate} />
              <GateNotice reason={selected.image ? confirmReason : null} />
              {selected.image?.meta?.status !== 'approved' && getReadableSceneImage(project, selected) &&
                <p className="muted">阅读器继续使用此前已确认的图片，确认新图后切换。</p>}
              {selected.image && <AssetMetaDetails asset={selected.image} label="场景图片元数据与来源" />}
              {!isCg && selected.image?.meta?.status === 'approved' && !confirmReason && (
                <BackgroundRevealReview key={`${selected.id}:${selected.image.meta.id}`} refs={selected.evidenceRefs}
                  saved={selected.image.meta.reveal?.reviewStatus === 'manual'}
                  pending={selected.image.meta.reveal?.safeToShowAtOffset === null}
                  onReview={(facts, pending) => onReviewReveal(selected.id, selected.image!.meta!.id, facts, pending)} />
              )}
              {selected.imageReplacementReviewRequired && (
                <p className="muted" role="status">原图已归档。请确认新的候选图，对应地点才会采用新版本。</p>
              )}
              {!isCg && <AdvancedDetails summary="添加剧情 CG">
                <label>关联原文段落
                  <select value={cgParagraph ?? selected.paragraphStartIdx} onChange={event => setCgParagraph(Number(event.target.value))}>
                    {project.novel.paragraphs.slice(selected.paragraphStartIdx, selected.paragraphEndIdx).map((item, offset) => (
                      <option key={item.id} value={selected.paragraphStartIdx + offset}>{item.text.slice(0, 48)}</option>
                    ))}
                  </select>
                </label>
                <button className="btn" disabled={busy} onClick={() => {
                  const cgId = onCreateCg(cgParagraph ?? selected.paragraphStartIdx);
                  if (cgId) setSelectedId(cgId);
                }}>为该段添加 CG</button>
              </AdvancedDetails>}
              {reportResult && <p role="status">{reportResult}</p>}
              {selected.image && <AdvancedDetails summary="标记图片异常">
                <label>异常类型
                  <select value={issueType} onChange={event => setIssueType(event.target.value as SceneAssetIssueType)}>
                    {Object.entries(SCENE_ASSET_ISSUE_LABELS).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
                  </select>
                </label>
                <label>备注（选填）
                  <input value={issueNote} maxLength={300} onChange={event => setIssueNote(event.target.value)} />
                </label>
                <button className="btn" disabled={busy} onClick={() => {
                  const affected = sceneReusesAsset(project, selected.image!);
                  if (onReportIssue(selected.id, issueType, issueNote)) {
                    setReportResult(`已标记异常并保留原图。${affected.length} 个场景的相同图片已隔离。`);
                  }
                }}>标记并归档</button>
              </AdvancedDetails>}
              {marked.length > 0 && <AdvancedDetails summary={`异常图像归档（${marked.length}）`}>
                {marked.map(({image, issue}, index) => (
                  <div key={image.meta?.id ?? index} className="info-block">
                    <p>{SCENE_ASSET_ISSUE_LABELS[issue.type]}{issue.note ? ` · ${issue.note}` : ''}</p>
                    <AssetMetaDetails asset={image} label="旧图来源与审核记录" />
                  </div>
                ))}
              </AdvancedDetails>}
            </div>

            <div className="scene-info-section">
              <h2>{selected.summary || '未命名场景'} <span className="muted" style={{ fontSize: '0.7em' }}>v{selected.promptVersion}</span></h2>
              {selected.type === 'background' && <AdvancedDetails summary="地点关联与背景版本">
                <MetaItem label="地点" value={identity?.locationName || selected.location || '待确认'} />
                <MetaItem label="当前版本" value={identity?.variantId || '证据不足，独立处理'} />
                <label>
                  核对原文后选择已有地点
                  <select value={locationChoice} onChange={event => setLocationChoice(event.target.value)}>
                    <option value="">请选择地点</option>
                    {candidates.map(item => <option key={item.locationId} value={item.sceneId}>{item.locationName}</option>)}
                  </select>
                </label>
                <div className="portrait-actions">
                  <button className="btn" disabled={busy || !locationChoice}
                    onClick={() => onSetLocation(selected.id, locationChoice)}>确认关联地点</button>
                  <button className="btn" disabled={busy || !(selected.locationCanonicalName || selected.location)}
                    onClick={() => onSetLocation(selected.id, null)}>设为独立地点</button>
                </div>
              </AdvancedDetails>}

              {!isCg && <div className="info-block">
                <h4>背景环境 <span className="muted" style={{ fontSize: '0.75em' }}>生图只使用这份环境数据</span></h4>
                <p className="muted">背景只展示环境，人物通过立绘显示；角色服装、随身物和剧情动作不会作为环境物件绘制。</p>
                {environmentReady && selectedEnvironment ? (
                  <>
                    <div className="scene-meta-grid">
                      {(['description', 'layout', 'camera', 'ambient', 'timeOfDay', 'lighting', 'weather'] as const).map(field => (
                        <MetaItem key={field} label={ENVIRONMENT_FIELD_LABELS[field]} value={selectedEnvironment[field] || '—'} />
                      ))}
                    </div>
                    {(selectedEnvironment.objects.length > 0 || selectedEnvironment.materials.length > 0) && (
                      <div className="tag-row">
                        {selectedEnvironment.objects.map((item, index) => <span key={`obj-${index}`} className="tag tag-required">{item}</span>)}
                        {selectedEnvironment.materials.map((item, index) => <span key={`mat-${index}`} className="tag">{item}</span>)}
                      </div>
                    )}
                    {selectedEnvironment.inferredAdditions.length > 0 && (
                      <div className="info-block">
                        <h4>视觉补全 <span className="muted" style={{ fontSize: '0.75em' }}>AI 为完成画面所作的保守推断，不是原文事实</span></h4>
                        <div className="tag-row">
                          {selectedEnvironment.inferredAdditions.map((addition, index) => <span key={index} className="tag tag-inferred">{addition}</span>)}
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                  <p className="muted">环境数据尚未准备完整。请在“阅读准备”中重新生成当前窗口，再审核背景提示词。</p>
                )}
              </div>}

              <AdvancedDetails summary="高级：叙事元数据（选角、证据与故事）">
                <p className="muted">这些内容用于选择角色、核对原文和展示故事，不会追加到背景生图请求。</p>
                <div className="scene-meta-grid">
                  <MetaItem label="叙事时间" value={selected.timeOfDay || '—'} />
                  <MetaItem label="叙事地点" value={selected.location || '—'} />
                  <MetaItem label="叙事光线" value={selected.lighting || '—'} />
                  <MetaItem label="叙事构图" value={selected.composition || '—'} />
                </div>

                {selected.requiredObjects.length > 0 && (
                  <div className="info-block">
                    <h4>叙事必备元素</h4>
                    <div className="tag-row">
                      {selected.requiredObjects.map((object, index) => <span key={index} className="tag tag-required">{object}</span>)}
                    </div>
                  </div>
                )}

                {selected.presentCharacters.length > 0 && (
                  <div className="info-block">
                    <h4>在场角色</h4>
                    <div className="tag-row">
                      {selected.presentCharacters.map(characterId => {
                        const character = project.characters.find(item => item.id === characterId);
                        return <span key={characterId} className="tag">{character?.name || characterId}</span>;
                      })}
                    </div>
                  </div>
                )}

                {selected.evidenceRefs.length > 0 && (
                  <div className="info-block">
                    <h4>原文证据</h4>
                    <div className="evidence-list">
                      {selected.evidenceRefs.map((evidence, index) => (
                        <blockquote key={index} className="evidence-quote">
                          "{evidence.quote}"
                          <footer>— {evidence.paragraphId}</footer>
                        </blockquote>
                      ))}
                    </div>
                  </div>
                )}

                {selected.inferredAdditions.length > 0 && (
                  <div className="info-block">
                    <h4>叙事推测补充 <span className="muted" style={{ fontSize: '0.75em' }}>AI 推测，请核实</span></h4>
                    <div className="tag-row">
                      {selected.inferredAdditions.map((addition, index) => <span key={index} className="tag tag-inferred">{addition}</span>)}
                    </div>
                  </div>
                )}
              </AdvancedDetails>

              <div className="info-block">
                <div className="prompt-header">
                  <h4>{isCg ? '剧情 CG 提示词' : '背景提示词'}</h4>
                  <div className={`status-badge status-${selected.promptStatus}`}>{statusLabel(selected.promptStatus)}</div>
                </div>
                <textarea
                  className="prompt-textarea"
                  value={selected.prompt}
                  onChange={event => onUpdatePrompt(selected.id, event.target.value)}
                  aria-invalid={!!promptProblem}
                  aria-describedby={promptProblem ? 'scene-prompt-problem' : undefined}
                  rows={5}
                />
                {promptProblem && <p className="reader-status-error" id="scene-prompt-problem">{promptProblem}</p>}
                <div className="prompt-actions">
                  <button className="btn btn-ghost" onClick={() => onSetStatus(selected.id, 'unreviewed')}>重置</button>
                  {promptProblem && environmentPrompt && environmentPrompt !== selected.prompt && (
                    <button className="btn btn-ghost" disabled={busy} onClick={() => onUpdatePrompt(selected.id, environmentPrompt)}>
                      从环境数据重建
                    </button>
                  )}
                  <button className="btn btn-danger" onClick={() => onSetStatus(selected.id, 'rejected')}>拒绝</button>
                  <button className="btn btn-accent" disabled={busy || !!promptProblem} onClick={() => onSetStatus(selected.id, 'approved')}>批准</button>
                </div>
              </div>

              <AdvancedDetails summary="高级：最终场景生成提示词预览">
                <pre className="prompt-preview">
                  {preview?.positive || '请先批准提示词与全书风格。'}
                </pre>
                {preview?.negative && <><p className="muted">负向候选内容，实际采用由工作流通道决定。</p>
                  <pre className="prompt-preview">{preview.negative}</pre></>}
              </AdvancedDetails>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
