import React, { useEffect, useMemo, useState } from 'react';
import { CHARACTER_PORTRAIT_EXPRESSIONS, POSE_TYPES } from '@shared/constants';
import { EXPRESSION_LABELS, POSE_LABELS } from '@shared/prompts';
import type { ExpressionType } from '@shared/constants';
import type { AppSettings, Character, Project, VisualDesign, VisualAsset, CharacterPromptStatus } from '@shared/schema';
import type { ImageTarget } from '@shared/bridge';
import { buildAssetPrompt, getReadablePortrait } from '@shared/visual-workflow';
import { characterPortraitDescription } from '@shared/reading-quality';
import { CharacterPromptRetryButton } from '../components/CharacterPromptRetryButton';
import { CharacterMergeControl } from '../components/CharacterMergeControl';
import { AdvancedDetails, AssetMetaDetails, AssetToneBadge, GateNotice, ReviewBadge, StepHeader } from '../ui';
import {
  REFERENCE_LABELS,
  assetSourceProblem,
  baseGateReason,
  combinedGate,
  currentBaseAsset,
  designApprovalProblem,
  designGateReason,
  isAssetCurrentApproved,
  paragraphPreview,
  pickReference,
  referenceOptions,
  reviewAsset,
  styleGateReason,
  targetGateReason,
  type AssetKindName
} from '../visual-helpers';

type PoseTypeValue = typeof POSE_TYPES[number];

const OPTIONAL_DESIGN_FIELDS = [
  { key: 'avoid', label: '负向提示词' },
  { key: 'designNotes', label: '审核备注（不参与生图）' }
] as const;

function safePromptPreview(project: Project, target: ImageTarget): string | null {
  try {
    return buildAssetPrompt(project, target);
  } catch {
    return null;
  }
}

function assetImage(asset: VisualAsset | null | undefined, alt: string, className = 'slot-image') {
  if (!asset) {
    return <div className={`${className} slot-image-empty`}>暂无图片</div>;
  }
  return <img className={className} src={asset.dataUrl} alt={alt} />;
}

export function CharacterStudioPage({
  initialId,
  project,
  settings,
  onUpdateDesign,
  onApproveDesign,
  onRetryCharacterPrompt,
  onMergeCharacters,
  textConfigured,
  onGenerateAsset,
  onImportAsset,
  onConfirmAsset,
  onUpdateReadingPose,
  onUpdatePrompt,
  onSetPromptStatus,
  onOpenStyle,
  busy,
  isBrowser
}: {
  initialId?: string;
  project: Project;
  settings: AppSettings | null;
  onUpdateDesign: (id: string, patch: Partial<VisualDesign>) => void;
  onApproveDesign: (id: string) => void;
  onRetryCharacterPrompt: (id: string) => Promise<boolean>;
  onMergeCharacters: (choice: import('@shared/character-identity').MergeChoice) => Promise<boolean>;
  textConfigured: boolean;
  onGenerateAsset: (id: string, target: ImageTarget, label: string) => void;
  onImportAsset: (id: string, kind: AssetKindName, slot?: string) => void;
  onConfirmAsset: (id: string, kind: AssetKindName, slot?: string) => void;
  onUpdateReadingPose: (id: string, pose: 'base' | PoseTypeValue) => void;
  onUpdatePrompt: (id: string, prompt: string) => void;
  onSetPromptStatus: (id: string, status: CharacterPromptStatus) => void;
  onOpenStyle: () => void;
  busy: boolean;
  isBrowser: boolean;
}) {
  const [selectedId, setSelectedId] = useState(initialId ?? project.characters[0]?.id ?? null);
  const [referenceChoice, setReferenceChoice] = useState<Record<string, string>>({});
  const [selectedExpression, setSelectedExpression] = useState<ExpressionType>('neutral');
  const [selectedPose, setSelectedPose] = useState<PoseTypeValue>('standing');

  useEffect(() => {
    setSelectedId(initialId ?? project.characters[0]?.id ?? null);
    setReferenceChoice({});
  }, [project.id]);

  useEffect(() => {
    if (!project.characters.some(character => character.id === selectedId)) setSelectedId(project.characters[0]?.id ?? null);
  }, [project.characters, selectedId]);

  const selected = project.characters.find(character => character.id === selectedId) || null;

  const providerReason = settings?.imageProvider.enabled
    ? null
    : '图像生成未启用。请到“设置”勾选“启用图像生成”，并配置文生图或本地 ComfyUI。';
  const browserReason = isBrowser ? '浏览器预览模式不能调用本地图像生成。请使用桌面应用。' : null;

  const setReference = (key: string, value: string) => {
    setReferenceChoice(previous => ({ ...previous, [key]: value }));
  };

  const designGate = selected ? designGateReason(project, selected) : null;
  const baseGate = selected ? baseGateReason(project, selected) : null;
  const styleGate = styleGateReason(project);
  const designActionGate = combinedGate(isBrowser ? '请在桌面应用中生成提示词。' : null,
    !textConfigured ? '请先在设置中配置文本模型和连接。' : null, styleGate);
  const designApproveGate = selected ? designApprovalProblem(project, selected) : null;
  const baseTarget: ImageTarget | null = selected
    ? { type: 'character', id: selected.id, kind: 'base' }
    : null;
  const baseReview = selected ? reviewAsset(project, selected, selected.basePortrait, 'base') : null;
  const baseGenerationGate = combinedGate(
    baseTarget ? targetGateReason(project, baseTarget) : null,
    providerReason,
    browserReason
  );
  const baseConfirmGate = combinedGate(
    designGate,
    selected?.basePortrait ? (baseReview?.tone === 'stale' ? baseReview.detail : null) : '该槽位还没有基准图。'
  );
  const effectiveBase = selected ? currentBaseAsset(project, selected) : null;

  const characterReadable = selected ? getReadablePortrait(project, selected, 'neutral') : null;

  return (
    <div className="page chars-page">
      <div className="page-header">
        <h1>角色视觉设计</h1>
        <p className="page-desc">
          在此审核基准立绘或补充参考图和姿态。需要对比新旧版本时，可返回 作品编辑重画。
        </p>
        <CharacterMergeControl key={project.id} characters={project.characters} disabled={busy} onMerge={onMergeCharacters} />
      </div>

      <div className="chars-layout studio-layout">
        <div className="chars-list">
          <h3>角色列表 ({project.characters.length})</h3>
          {project.characters.length === 0 && <p className="muted">暂无角色，请先分析小说。</p>}
          {project.characters.map(character => {
            let thumb: VisualAsset | null = null;
            try { thumb = getReadablePortrait(project, character, 'neutral'); } catch { thumb = null; }
            return (
              <div key={character.id} className={`char-list-item ${selectedId === character.id ? 'active' : ''}`}
                onClick={() => setSelectedId(character.id)}>
                <div className="char-thumb">
                  {thumb ? <img src={thumb.dataUrl} alt="" />
                    : <span className="char-initials">{character.name.slice(0, 1)}</span>}
                </div>
                <div className="char-list-info">
                  <div className="char-list-name">{character.name}</div>
                  <div className="char-list-badges">
                    <span className={`status-badge status-${character.visualDesign.status}`}>
                      {character.visualDesign.status === 'approved' ? '设计已批准' : '设计待批准'}
                    </span>
                    <span className="muted">v{character.visualDesign.version}</span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {selected && (
          <div className="char-studio">
            <div className="studio-identity">
              <div>
                <h2>{selected.name}</h2>
                <p className="muted">
                  别名：{selected.aliases.length ? selected.aliases.join('、') : '无'} · 设计 v{selected.visualDesign.version} · 风格 v{project.visualStyle.version}
                </p>
              </div>
              <div className="studio-identity-art">
                {characterReadable
                  ? <img src={characterReadable.dataUrl} alt={`${selected.name}当前阅读器立绘`} />
                  : <span className="muted">阅读器暂无可确认立绘</span>}
              </div>
            </div>

            <details className="studio-step optional-step" key={selected.id + '-1'}>
              <summary>风格与审核状态</summary>
              <StepHeader
                step={1}
                title="全书风格前提"
                description="角色设计和生图必须基于已批准的全书视觉风格。这里只显示状态，可在 作品编辑编辑。"
                done={!styleGate}
              >
                <button className="btn btn-ghost" onClick={onOpenStyle}>查看 / 编辑全书风格</button>
              </StepHeader>
              <div className="inline-summary">
                <ReviewBadge status={project.visualStyle.status} />
                <span className="muted">风格 v{project.visualStyle.version}</span>
                <span className="muted">{project.visualStyle.rendering ? `渲染：${project.visualStyle.rendering}` : '尚未填写渲染方式'}</span>
              </div>
              <GateNotice reason={styleGate} />
            </details>

            <details className="studio-step optional-step" key={selected.id + '-2'}>
              <summary>原文依据与详细设计</summary>
              <StepHeader
                step={2}
                title="原文事实与未知信息"
                description="左侧是分析阶段提取的事实与出处，不是设计提案。原文没有写的年龄、伤疤、衣着细节不能被当成事实。"
              />
              <div className="fact-proposal-layout">
                <div className="fact-column">
                  <div className="info-block">
                    <h4>外貌事实（含段落证据）</h4>
                    {selected.appearanceFacts.length === 0 && <p className="muted">原文没有明确外貌描述。</p>}
                    <ul className="fact-list">
                      {selected.appearanceFacts.map((fact, index) => (
                        <li key={index}>
                          <span className="fact-desc">{fact.description}</span>
                          <span className="fact-evidence">
                            证据：{fact.evidenceParagraphIds.length ? fact.evidenceParagraphIds.join('、') : '无'}
                          </span>
                          {fact.evidenceParagraphIds.map(paragraphId => (
                            <span className="fact-quote" key={paragraphId}>“{paragraphPreview(project, paragraphId, 70)}”</span>
                          ))}
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="info-block">
                    <h4>未知信息</h4>
                    {selected.unknowns.length === 0
                      ? <p className="muted">分析结果未列出未知信息。仍需人工判断设计中的推断。</p>
                      : <div className="tag-row">{selected.unknowns.map((unknown, index) => <span key={index} className="tag tag-unknown">{unknown}</span>)}</div>}
                  </div>

                  {selected.visualSuggestions.length > 0 && (
                    <div className="info-block">
                      <h4>旧版视觉建议 <span className="muted">（AI 提取，非事实）</span></h4>
                      <div className="tag-row">
                        {selected.visualSuggestions.map((suggestion, index) => (
                          <span key={index} className="tag tag-proposal">{suggestion}</span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <div className="proposal-column">
                  <div className="proposal-banner">
                    <strong>详细视觉设计 · 提案</strong>
                    <span>与左侧事实分开审核。AI 提案不会自动批准，也不会把未知信息写成确定事实。</span>
                  </div>
                  <div className="design-toolbar">
                    <ReviewBadge status={selected.visualDesign.status} />
                    <span className="muted">设计 v{selected.visualDesign.version}</span>
                    <CharacterPromptRetryButton key={`${project.id}:${selected.id}`}
                      onRetry={() => onRetryCharacterPrompt(selected.id)}
                      disabledReason={designActionGate ?? (busy ? '正在处理其他任务，请稍候。' : null)} />
                    <button className="btn" onClick={() => onApproveDesign(selected.id)} disabled={busy || !!designApproveGate}
                      title={designApproveGate ?? '批准当前详细设计'}>
                      批准当前设计
                    </button>
                  </div>
                  {selected.visualDesign.pendingPortraitReview && <p role="status" className="reading-source-line">
                    {selected.visualDesign.portraitRepair === 'exhausted' ? '已保留简化稿，可在作品编辑中批量重试。'
                      : '阅读计划运行时会自动修复立绘提示词，无需逐个重试。'}
                  </p>}
                  <GateNotice reason={designActionGate} />
                  {designApproveGate && designApproveGate !== designActionGate && (
                    <p className="gate-reason small">⚠ {designApproveGate}</p>
                  )}

                  <div className="form-item">
                    <label htmlFor={`design-${selected.id}-portrait`}>立绘描述</label>
                    <textarea
                      id={`design-${selected.id}-portrait`}
                      className="prompt-textarea design-field"
                      rows={5}
                      value={selected.visualDesign.portraitPrompt ?? characterPortraitDescription(selected.visualDesign)}
                      placeholder="用一段话描述同一个人物在同一时刻的可见外观。"
                      onChange={event => onUpdateDesign(selected.id, { portraitPrompt: event.target.value })}
                    />
                  </div>
                  <details>
                    <summary>负向提示词与审核备注（可选）</summary>
                    {OPTIONAL_DESIGN_FIELDS.map(field => (
                      <div className="form-item" key={field.key}>
                        <label htmlFor={`design-${selected.id}-${field.key}`}>{field.label}</label>
                        <textarea
                          id={`design-${selected.id}-${field.key}`}
                          className="prompt-textarea design-field"
                          rows={2}
                          value={selected.visualDesign[field.key]}
                          onChange={event => onUpdateDesign(selected.id, { [field.key]: event.target.value })}
                        />
                      </div>
                    ))}
                  </details>
                  <p className="muted">修改后请重新批准设计。旧版图片仍可在项目中保留。</p>
                </div>
              </div>
            </details>

            <section className="studio-step">
              <StepHeader
                step={3}
                title="基准立绘"
                description="基准立绘是后续所有参考图、表情和姿态的源头。可生成或导入候选图，人工确认后才可用于派生。"
                done={!!effectiveBase}
              >
                <button className="btn btn-accent" onClick={() => baseTarget && onGenerateAsset(selected.id, baseTarget, `生成 ${selected.name} 基准立绘`)}
                  disabled={busy || !baseTarget || !!baseGenerationGate} title={baseGenerationGate ?? '使用当前已批准风格与设计生成基准立绘'}>
                  生成基准立绘
                </button>
                <button className="btn" onClick={() => onImportAsset(selected.id, 'base')} disabled={busy || isBrowser}
                  title={isBrowser ? '浏览器预览模式不支持选择本地图片' : '从本地导入 PNG/JPEG/WebP 作为候选基准'}>
                  导入图片
                </button>
                <button className="btn btn-ghost" onClick={() => onConfirmAsset(selected.id, 'base')}
                  disabled={busy || !selected.basePortrait || !!baseConfirmGate}
                  title={baseConfirmGate ?? '人工确认当前候选图为本流程基准'}>
                  确认当前基准
                </button>
              </StepHeader>
              <GateNotice reason={baseGenerationGate} />

              {(() => {
                const review = baseReview ?? reviewAsset(project, selected, selected.basePortrait, 'base');
                return (
                  <div className="slot-card base-slot">
                    <div className="slot-image-wrap">
                      {assetImage(selected.basePortrait, `${selected.name}基准立绘`, 'slot-image base-image')}
                    </div>
                    <div className="slot-info">
                      <div className="slot-heading">
                        <strong>基准立绘</strong>
                        <AssetToneBadge review={review} />
                      </div>
                      <p className="asset-review-detail">{review.detail}</p>
                      {effectiveBase && selected.basePortrait && effectiveBase.meta?.id !== selected.basePortrait.meta?.id && (
                        <p className="gate-reason small">
                          当前槽位是尚未确认的候选图；已确认的旧基准仍保留在资产归档中，阅读器和派生生成会继续使用它，直到你确认新图。
                        </p>
                      )}
                      <p className="muted">
                        基准图由现有文生图提供方生成，不会偷偷改走其他服务。参考图、表情和姿态则必须使用参考图编辑工作流。
                      </p>
                      {selected.basePortrait?.meta && (
                        <AdvancedDetails summary="高级：完整生成提示词预览">
                          <pre className="prompt-preview">{safePromptPreview(project, baseTarget ?? { type: 'character', id: selected.id, kind: 'base' }) ?? '当前条件不足，无法预览。'}</pre>
                        </AdvancedDetails>
                      )}
                      {selected.basePortrait && <AssetMetaDetails asset={selected.basePortrait} />}
                      {effectiveBase && effectiveBase !== selected.basePortrait && (
                        <AssetMetaDetails asset={effectiveBase} label="仍生效的已确认基准图（归档）" />
                      )}
                    </div>
                  </div>
                );
              })()}
            </section>

            <details className="studio-step optional-step" key={selected.id + '-4'}>
              <summary>参考图 · 正面、侧面、背面和面部</summary>
              <StepHeader
                step={4}
                title="正面 / 侧面 / 背面 / 面部参考"
                description="四张独立参考图。每张都要先选择一张已确认的参考来源，再用参考图编辑生成或导入，最后人工确认。"
                done={(['front', 'side', 'back', 'face'] as const).every(kind => isAssetCurrentApproved(project, selected, selected.referenceImages[kind], kind))}
              />
              <GateNotice reason={baseGate} />
              <div className="reference-grid">
                {(['front', 'side', 'back', 'face'] as const).map(kind => {
                  const key = `ref:${kind}`;
                  const asset = selected.referenceImages[kind];
                  const review = reviewAsset(project, selected, asset, kind);
                  const options = referenceOptions(project, selected);
                  const reference = pickReference(options, referenceChoice[key]);
                  const target: ImageTarget = { type: 'character', id: selected.id, kind, ...(reference ? { reference } : {}) };
                  const generationGate = combinedGate(
                    targetGateReason(project, target),
                    providerReason,
                    browserReason
                  );
                  const confirmGate = combinedGate(
                    baseGate,
                    assetSourceProblem(project, selected, asset),
                    asset ? (review.tone === 'stale' ? review.detail : null) : '该槽位还没有图片。'
                  );
                  return (
                    <div className="slot-card reference-slot" key={kind}>
                      <div className="slot-heading">
                        <strong>{REFERENCE_LABELS[kind]}</strong>
                        <AssetToneBadge review={review} />
                      </div>
                      <div className="slot-image-wrap compact">
                        {assetImage(asset, `${selected.name}${REFERENCE_LABELS[kind]}`, 'slot-image')}
                      </div>
                      <div className="slot-actions">
                        <label className="reference-select-label">参考来源
                          <select value={reference ?? ''} onChange={event => setReference(key, event.target.value)}
                            disabled={busy || options.length === 0}>
                            {options.length === 0 && <option value="">无已确认参考图</option>}
                            {options.map(option => (
                              <option key={option.value} value={option.value}>{option.label}</option>
                            ))}
                          </select>
                        </label>
                        <button className="btn btn-accent" onClick={() => onGenerateAsset(selected.id, target, `生成 ${selected.name} · ${REFERENCE_LABELS[kind]}`)}
                          disabled={busy || !!generationGate} title={generationGate ?? '使用所选参考图进行图像编辑生成'}>
                          生成
                        </button>
                        <button className="btn" onClick={() => onImportAsset(selected.id, kind)} disabled={busy || isBrowser}
                          title={isBrowser ? '浏览器预览模式不支持导入' : '导入本地候选图'}>
                          导入
                        </button>
                        <button className="btn btn-ghost" onClick={() => onConfirmAsset(selected.id, kind)}
                          disabled={busy || !asset || !!confirmGate}
                          title={confirmGate ?? '确认这张图可用于后续派生与阅读'}>
                          确认
                        </button>
                      </div>
                      {generationGate && <p className="gate-reason small">⚠ {generationGate}</p>}
                      {confirmGate && confirmGate !== generationGate && (
                        <p className="gate-reason small">确认条件：⚠ {confirmGate}</p>
                      )}
                      {asset && <AssetMetaDetails asset={asset} label={`${REFERENCE_LABELS[kind]}元数据`} />}
                    </div>
                  );
                })}
              </div>
            </details>

            <details className="studio-step optional-step" key={selected.id + '-5'}>
              <summary>表情图片</summary>
              <StepHeader
                step={5}
                title="表情"
                description="表情生成已暂停。可查看、导入和确认表情图片，阅读器仍可使用已确认的表情。"
                done={CHARACTER_PORTRAIT_EXPRESSIONS.every(expression => isAssetCurrentApproved(project, selected, selected.expressionPortraits[expression], 'expression'))}
              />
              <GateNotice reason={baseGate} />
              <div className="expression-studio">
                <div className="expression-tabs">
                  {CHARACTER_PORTRAIT_EXPRESSIONS.map(expression => {
                    const state = reviewAsset(project, selected, selected.expressionPortraits[expression], 'expression');
                    return (
                      <button key={expression}
                        className={`expression-tab ${selectedExpression === expression ? 'active' : ''}`}
                        onClick={() => setSelectedExpression(expression)}>
                        <span>{EXPRESSION_LABELS[expression]}</span>
                        <span className={`expression-dot expression-dot-${state.tone}`} title={state.label}></span>
                      </button>
                    );
                  })}
                </div>
                {(() => {
                  const asset = selected.expressionPortraits[selectedExpression] ?? null;
                  const review = reviewAsset(project, selected, asset, 'expression');
                  const confirmGate = combinedGate(
                    baseGate,
                    assetSourceProblem(project, selected, asset),
                    asset ? (review.tone === 'stale' ? review.detail : null) : '该表情还没有图片。'
                  );
                  return (
                    <div className="slot-card expression-slot">
                      <div className="slot-heading">
                        <strong>{EXPRESSION_LABELS[selectedExpression]} 表情</strong>
                        <AssetToneBadge review={review} />
                      </div>
                      <div className="slot-image-wrap compact">
                        {assetImage(asset, `${selected.name}${EXPRESSION_LABELS[selectedExpression]}表情`, 'slot-image')}
                      </div>
                      <div className="slot-actions">
                        <button className="btn" onClick={() => onImportAsset(selected.id, 'expression', selectedExpression)}
                          disabled={busy || isBrowser} title={isBrowser ? '浏览器预览模式不支持导入' : '导入本地候选表情图'}>
                          导入
                        </button>
                        <button className="btn btn-ghost" onClick={() => onConfirmAsset(selected.id, 'expression', selectedExpression)}
                          disabled={busy || !asset || !!confirmGate}
                          title={confirmGate ?? '确认该表情可用于阅读器'}>
                          确认
                        </button>
                      </div>
                      {confirmGate && (
                        <p className="gate-reason small">确认条件：⚠ {confirmGate}</p>
                      )}
                      <p className="asset-review-detail">{review.detail}</p>
                      {asset && <AssetMetaDetails asset={asset} label={`${EXPRESSION_LABELS[selectedExpression]}表情元数据`} />}
                    </div>
                  );
                })()}
              </div>
            </details>

            <details className="studio-step optional-step" key={selected.id + '-6'}>
              <summary>姿态与阅读选用</summary>
              <StepHeader
                step={6}
                title="姿态与阅读选用"
                description="站姿、坐姿、转身各为独立槽位。阅读器优先使用已确认表情，其次使用你选定的姿态，最后使用基准立绘。"
              />
              <GateNotice reason={baseGate} />
              <div className="pose-studio">
                <div className="pose-tabs">
                  {POSE_TYPES.map(pose => {
                    const state = reviewAsset(project, selected, selected.posePortraits[pose], 'pose');
                    return (
                      <button key={pose}
                        className={`expression-tab ${selectedPose === pose ? 'active' : ''}`}
                        onClick={() => setSelectedPose(pose)}>
                        <span>{POSE_LABELS[pose]}</span>
                        <span className={`expression-dot expression-dot-${state.tone}`} title={state.label}></span>
                      </button>
                    );
                  })}
                </div>
                <div className="pose-main">
                  {(() => {
                    const key = `pose:${selectedPose}`;
                    const asset = selected.posePortraits[selectedPose] ?? null;
                    const review = reviewAsset(project, selected, asset, 'pose');
                    const options = referenceOptions(project, selected);
                    const reference = pickReference(options, referenceChoice[key]);
                    const target: ImageTarget = {
                      type: 'character', id: selected.id, kind: 'pose', pose: selectedPose,
                      ...(reference ? { reference } : {})
                    };
                    const generationGate = combinedGate(
                      targetGateReason(project, target),
                      providerReason,
                      browserReason
                    );
                    const confirmGate = combinedGate(
                      baseGate,
                      assetSourceProblem(project, selected, asset),
                      asset ? (review.tone === 'stale' ? review.detail : null) : '该姿态还没有图片。'
                    );
                    return (
                      <div className="slot-card pose-slot">
                        <div className="slot-heading">
                          <strong>{POSE_LABELS[selectedPose]} 姿态</strong>
                          <AssetToneBadge review={review} />
                        </div>
                        <div className="slot-image-wrap compact">
                          {assetImage(asset, `${selected.name}${POSE_LABELS[selectedPose]}姿态`, 'slot-image')}
                        </div>
                        <div className="slot-actions">
                          <label className="reference-select-label">参考来源
                            <select value={reference ?? ''} onChange={event => setReference(key, event.target.value)}
                              disabled={busy || options.length === 0}>
                              {options.length === 0 && <option value="">无已确认参考图</option>}
                              {options.map(option => (
                                <option key={option.value} value={option.value}>{option.label}</option>
                              ))}
                            </select>
                          </label>
                          <button className="btn btn-accent" onClick={() => onGenerateAsset(selected.id, target, `生成 ${selected.name} · ${POSE_LABELS[selectedPose]}姿态`)}
                            disabled={busy || !!generationGate} title={generationGate ?? '用参考图编辑生成该姿态'}>
                            生成
                          </button>
                          <button className="btn" onClick={() => onImportAsset(selected.id, 'pose', selectedPose)}
                            disabled={busy || isBrowser} title={isBrowser ? '浏览器预览模式不支持导入' : '导入本地候选姿态图'}>
                            导入
                          </button>
                          <button className="btn btn-ghost" onClick={() => onConfirmAsset(selected.id, 'pose', selectedPose)}
                            disabled={busy || !asset || !!confirmGate}
                            title={confirmGate ?? '确认该姿态可用于阅读器'}>
                            确认
                          </button>
                        </div>
                        {generationGate && <p className="gate-reason small">⚠ {generationGate}</p>}
                        {confirmGate && confirmGate !== generationGate && (
                          <p className="gate-reason small">确认条件：⚠ {confirmGate}</p>
                        )}
                        <p className="asset-review-detail">{review.detail}</p>
                        {asset && <AssetMetaDetails asset={asset} label={`${POSE_LABELS[selectedPose]}姿态元数据`} />}
                      </div>
                    );
                  })()}

                  <div className="reading-pose-panel">
                    <label htmlFor="reading-pose">阅读器使用姿态</label>
                    <select id="reading-pose" value={selected.readingPose}
                      onChange={event => {
                        const value = event.target.value;
                        if (value === 'base' || (POSE_TYPES as readonly string[]).includes(value)) {
                          onUpdateReadingPose(selected.id, value as 'base' | PoseTypeValue);
                        }
                      }}>
                      <option value="base">只用基准立绘</option>
                      {POSE_TYPES.map(pose => (
                        <option key={pose} value={pose}>{POSE_LABELS[pose]}</option>
                      ))}
                    </select>
                    <p className="muted">
                      只使用已确认且与当前风格/设计版本一致的姿态。旧版或过期图片仍会保留在槽位并显示“已过期”，但不会被阅读器选用。
                    </p>
                  </div>
                </div>
              </div>
            </details>

            {selected.prompt && <details className="studio-step optional-step" key={selected.id + '-7'}>
              <summary>旧项目提示词</summary>
              <StepHeader
                step={7}
                title="旧版提示词（兼容）"
                description="原有角色提示词与审批状态仍保留，用于兼容旧项目和旧素材。新流程以全书风格与详细设计为准。"
              />
              <AdvancedDetails summary="展开旧版提示词编辑与审核">
                <div className="prompt-header">
                  <h4>角色提示词</h4>
                  <ReviewBadge status={selected.promptStatus} />
                </div>
                <textarea
                  className="prompt-textarea"
                  aria-label="角色提示词"
                  value={selected.prompt}
                  onChange={event => onUpdatePrompt(selected.id, event.target.value)}
                  rows={5}
                />
                <div className="prompt-actions">
                  <span className="muted">v{selected.promptVersion}</span>
                  <button className="btn btn-ghost" onClick={() => onSetPromptStatus(selected.id, 'unreviewed')}>重置</button>
                  <button className="btn btn-danger" onClick={() => onSetPromptStatus(selected.id, 'rejected')}>拒绝</button>
                  <button className="btn btn-accent" disabled={!selected.prompt.trim()} onClick={() => onSetPromptStatus(selected.id, 'approved')}>批准旧提示词</button>
                </div>
              </AdvancedDetails>
            </details>}
          </div>
        )}
      </div>
    </div>
  );
}
