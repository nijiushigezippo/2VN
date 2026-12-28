import React, { useEffect, useState } from 'react';
import { PORTRAIT_AXES, qualityReportDelta, type PortraitReview, type QualityMetric, type QualityObservations,
  type QualityReport, type QualityReportSummary, type QualitySample } from '@shared/quality-evaluation';
import type { Project } from '@shared/schema';
import './quality-evaluation.css';

const metricLabels: Record<string, string> = {
  sourceIntegrity: '原文完整率', sourceExact: '全书逐字保真', layoutWhitespace: '布局空白字符', presentationSegments: '正文演出片段',
  identityPrecision: '人物识别准确率', identityRecall: '人物识别召回率', aliasPrecision: '别名归并准确率', aliasRecall: '别名归并召回率',
  duplicateIdentities: '人物重复建档', mergedDistinctIdentities: '不同人物错误归并', duplicateBaseDemand: '重复基准立绘需求',
  dialogueType: '对白与旁白分类准确率', thoughtAccuracy: '心理活动识别率', speakerAccuracy: '说话人归属准确率',
  speakerCoverage: '有效说话人覆盖率', unknownSpeaker: '未知说话人比例', emotionAccuracy: '情绪准确率', emotionCoverage: '情绪覆盖率',
  dialogueAnnotationCoverage: '演出标注覆盖率', degradedDialogue: '演出降级率', locationAccuracy: '地点准确率', cutPrecision: '换场精确率',
  cutRecall: '换场召回率', cutF1: '场景切换 F1', unjustifiedCuts: '无依据换场', missedCuts: '漏换场',
  narrativeLayer: '叙事层准确率', layerConflicts: '叙事层冲突', duplicateLocations: '地点重复建档', shotTiming: '镜头时机',
  visualFocus: '视觉焦点准确率', backgroundStructuralMatch: '背景结构匹配率', backgroundContentMatch: '图片内容匹配率（人工）',
  reviewedImageCoverage: '背景人工审核覆盖率', visualCoverage: '有效画面覆盖率', neutralBackground: '氛围背景比例',
  backgroundUnknown: '画面内容未知率', backgroundExpectedMissing: '需要而缺失的背景', unexplainedBackgroundMissing: '原因不明的背景缺失',
  earlyReveals: '提前揭露', rollbackAgreement: '逆序访问指令一致率', renderedAgreement: '原生画面观察一致率',
  portraitConsistency: '立绘视觉一致率（人工）', textRequests: '文本模型请求', inputTokens: '输入 Token', outputTokens: '输出 Token',
  reportedInputTokens: '回传输入 Token', reportedOutputTokens: '回传输出 Token',
  estimatedInputTokens: '估算阶段输入 Token', estimatedOutputTokens: '估算阶段输出 Token',
  estimatedStages: '用量估算阶段', stageTime: '阶段耗时合计', cacheHits: '阶段缓存命中', cacheMisses: '记录到的缓存未命中',
  comfySubmissions: '实际 ComfyUI /prompt 尝试', assetReuses: '背景复用', generatedNotAdopted: '生成成功未采用',
  firstReadableTime: '打开项目至首次可阅读', firstBackgroundTime: '打开项目至首个有效背景可用'
};
const primary = ['sourceIntegrity', 'identityPrecision', 'speakerAccuracy', 'cutF1', 'backgroundStructuralMatch',
  'backgroundContentMatch', 'portraitConsistency', 'unjustifiedCuts', 'earlyReveals', 'neutralBackground', 'textRequests', 'comfySubmissions'];
const labels = { fixedFeatures: '固定外貌特征', face: '五官与脸型', hairAndBody: '发型与体型',
  sourceAppearance: '原著外貌', clothingState: '服装与剧情状态', style: '全书画风', composition: '构图' };
const format = (metric: QualityMetric | undefined, value = metric?.value) => value == null ? '未评测'
  : metric?.unit === 'ratio' ? `${(value * 100).toFixed(1)}%`
    : metric?.unit === 'ms' ? `${(value / 1000).toFixed(2)} 秒` : value.toLocaleString('zh-CN');
const modeName = { 'offline-replay': '离线模型响应回放', 'saved-snapshot': '保存快照', 'live-model-recording': '真模型录制' };
const outcome = { match: '符合', acceptable: '可接受', mismatch: '冲突', neutral_fallback: '氛围降级', missing: '缺少画面', unknown: '证据不足' };
const localDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });
const reportTime = (stamp: string) => {
  const date = new Date(stamp);
  return Number.isFinite(date.getTime()) ? localDate.format(date) : '时间未知';
};

type Session = { projectId: string; openedAt: number; observations: QualityObservations };

export function QualityEvaluationPage({ project, session }: { project: Project | null; session: Session | null }) {
  const api = window.inkscene;
  const [history, setHistory] = useState<QualityReportSummary[]>([]);
  const [report, setReport] = useState<QualityReport | null>(null);
  const [compare, setCompare] = useState<QualityReport | null>(null);
  const [sampleId, setSampleId] = useState('');
  const [unitId, setUnitId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const list = await api.listQualityReports();
        if (!alive) return;
        if (!list.ok) throw new Error(list.error);
        setHistory(list.data);
        if (list.data[0]) {
          const first = await api.readQualityReport(list.data[0].id);
          if (!alive) return;
          if (!first.ok) throw new Error(first.error);
          setReport(first.data);
        }
      } catch (problem) { if (alive) setError(problem instanceof Error ? problem.message : String(problem)); }
    })();
    return () => { alive = false; };
  }, [api]);

  async function perform(action: () => Promise<void>) {
    setBusy(true); setError(null);
    try { await action(); }
    catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); }
    finally { setBusy(false); }
  }

  async function adopt(next: QualityReport) {
    setReport(next);
    const list = await api.listQualityReports();
    if (!list.ok) throw new Error(list.error);
    setHistory(list.data);
  }

  async function read(id: string, side: 'report' | 'compare') {
    if (!id && side === 'compare') { setCompare(null); return; }
    const result = await api.readQualityReport(id);
    if (!result.ok) throw new Error(result.error);
    if (side === 'compare') setCompare(result.data);
    else { setReport(result.data); setSampleId(''); setUnitId(''); }
  }

  const sample = report?.samples.find(item => item.id === sampleId) ?? report?.samples[0];
  const unit = sample?.units.find(item => item.id === unitId) ?? sample?.units[0];
  const unitIssues = sample?.issues.filter(issue => issue.unitId ? issue.unitId === unit?.id : issue.paragraphId === unit?.paragraphId) ?? [];
  const delta = report && compare ? qualityReportDelta(compare, report) : null;
  return <section className="page quality-page">
    <header className="quality-toolbar">
      <h1>生成质量评测</h1>
      <button className="btn" disabled={busy} onClick={() => void perform(async () => {
        const result = await api.importQualityReport();
        if (!result.ok) throw new Error(result.error);
        if (result.data) await adopt(result.data);
      })}>导入报告</button>
      <button className="btn btn-primary" disabled={busy || !project} onClick={() => void perform(async () => {
        if (!project) return;
        const context = session?.projectId === project.id ? session : null;
        const result = await api.evaluateQualitySnapshot(project, context?.observations, context?.openedAt);
        if (!result.ok) throw new Error(result.error);
        await adopt(result.data);
      })}>{busy ? '处理中…' : '评估当前项目（离线）'}</button>
    </header>
    {error && <p role="alert" className="quality-error">{error}</p>}
    {!report ? <p>请选择一份评测报告。</p> : <>
      <div className="quality-toolbar">
        <label>当前报告 <select aria-label="当前报告" disabled={busy} value={report.id}
          onChange={event => void perform(() => read(event.target.value, 'report'))}>
          {history.map(item => <option key={item.id} value={item.id}>{item.title} · {reportTime(item.createdAt)}</option>)}
        </select></label>
        <label>对比基准 <select aria-label="对比基准" disabled={busy} value={compare?.id ?? ''}
          onChange={event => void perform(() => read(event.target.value, 'compare'))}>
          <option value="">选择可比报告</option>
          {history.filter(item => item.id !== report.id).map(item => <option key={item.id} value={item.id}>{item.title} · {item.id.slice(-8)}</option>)}
        </select></label>
        <span>{report.samples.length} 个样本 · V{report.appVersion} · {report.private ? '私人报告' : '公开合成数据'}</span>
      </div>
      {report.notes.map(note => <p className="quality-muted" key={note}>{note}</p>)}
      <div className="quality-metrics">
        {primary.map(key => <div className="quality-metric" key={key}
          title={report.metrics[key]?.note ?? metricLabels[key]}>
          <span>{metricLabels[key]}</span><strong>{format(report.metrics[key])}</strong>
          {report.metrics[key]?.denominator ? <small>{report.metrics[key].numerator} / {report.metrics[key].denominator}</small> : null}
        </div>)}
      </div>
      {compare && !delta && <p role="status">两份报告的测试集、规则或运行配置有差异，无法直接比较。</p>}
      <details open={!!delta}>
        <summary>{delta ? '版本对比与完整指标' : '查看完整指标'}</summary>
        <div className="quality-table"><table><thead><tr><th>指标</th>{delta && <th>对比基准</th>}<th>当前</th>{delta && <th>变化</th>}<th>样本量</th></tr></thead>
          <tbody>{Object.entries(metricLabels).map(([key, label]) => {
            const item = report.metrics[key], change = delta?.[key];
            return <tr key={key}><th scope="row">{label}</th>{delta && <td>{format(compare?.metrics[key])}</td>}<td>{format(item)}</td>
              {delta && <td>{change == null ? '未评测' : `${change > 0 ? '+' : ''}${item?.unit === 'ratio' ? `${(change * 100).toFixed(1)} 个百分点` : format(item, change)}`}</td>}
              <td>{item?.denominator ? `${item.numerator} / ${item.denominator}` : '—'}</td></tr>;
          })}</tbody></table></div>
      </details>
      {sample && <>
        <div className="quality-toolbar"><h2>逐段画面诊断</h2>
          <label>测试样本 <select aria-label="测试样本" value={sample.id}
            onChange={event => { setSampleId(event.target.value); setUnitId(''); }}>
            {report.samples.map(item => <option value={item.id} key={item.id}>{item.title}</option>)}
          </select></label>
          <span>{modeName[sample.mode]} · {sample.issues.length} 条诊断 · 姓名栏 {sample.uiSpeakerLabels} 次</span>
        </div>
        <div className="quality-diagnostics">
          <section className="quality-column"><h3>阅读单元</h3><div className="quality-unit-list">
            {sample.units.map(item => <button type="button" key={item.id} aria-pressed={unit?.id === item.id}
              onClick={() => setUnitId(item.id)}>
              <span>{item.chapterId} / {item.paragraphId}</span><small>{item.start}–{item.end} · {outcome[item.structural]}</small>
            </button>)}
          </div><h3>错误定位</h3><div className="quality-unit-list">
            {sample.issues.map((issue, i) => {
              const location = issue.unitId ?? sample.units.find(item => item.paragraphId === issue.paragraphId)?.id;
              return location ? <button key={i} onClick={() => setUnitId(location)}>{issue.code} · {issue.paragraphId ?? '全书'}</button>
                : <p className="quality-muted" key={i}>{issue.code} · {issue.reason}</p>;
            })}
            {!sample.issues.length && <p className="quality-muted">无已定位的错误</p>}
          </div></section>
          <section className="quality-column"><h3>选中画面与原文</h3>
            {unit?.preview ? <img className="quality-frame" src={unit.preview} alt="离线选中的背景缩略图" />
              : <div className="quality-placeholder">{unit?.selected ? '报告未包含图像预览' : '没有选中具体背景'}</div>}
            {unit && <>
              <p>{unit.rendered === 'unobserved' ? '原生 Ren’Py 画面未观察' : unit.rendered === 'observed_match' ? '原生画面观察一致' : '原生画面观察不一致'}</p>
              <blockquote>{unit.text ?? '报告未包含原文。'}</blockquote>
              <h4>镜头时间轴</h4><div className="quality-timeline"><span>{unit.start}</span>
                <strong>{unit.shot ?? '常规演出'}</strong><span>{unit.end}</span></div>
              <p className="quality-muted">{unit.shotRange ? `镜头作用范围 ${unit.shotRange.join('–')}` : '该单元没有独立镜头'}</p>
              <h4>Ren’Py 素材指令</h4>
              <dl><dt>背景</dt><dd>{unit.command.background}</dd><dt>人物</dt><dd>{unit.command.portrait ?? '无'}</dd><dt>CG</dt><dd>{unit.command.cg ?? '无'}</dd></dl>
            </>}
          </section>
          <section className="quality-column"><h3>事实与素材决策</h3>{unit && <>
            <dl><dt>地点</dt><dd>{unit.location ?? '未知'}</dd><dt>叙事层</dt><dd>{unit.frame ?? '未知'}</dd>
              <dt>焦点</dt><dd>{unit.focus ?? '未标注'}</dd><dt>正文类型 / 说话人</dt><dd>{unit.kind} / {unit.speaker ?? '未标注'}</dd>
              <dt>结构 / 图片内容</dt><dd>{outcome[unit.structural]} / {outcome[unit.imageContent]}</dd>
              <dt>最终素材</dt><dd>{unit.selected?.assetId ?? '无'}{unit.selected?.location ? ` · ${unit.selected.location}` : ''}</dd></dl>
            {unit.reviewNote && <p>{unit.reviewNote}</p>}
            {unit.selectionReason && <p>{unit.selectionReason}</p>}
            <h4>原文事实证据</h4>{unit.facts.length ? <ul>{unit.facts.map((fact, i) => <li key={i}>{fact}</li>)}</ul> : <p>当前没有已确认事实。</p>}
            <h4>候选与拒绝原因</h4>{unit.candidates.length ? <ul>{unit.candidates.map((item, i) => <li key={i}>
              {item.sceneId} · {item.assetId ?? '无图'} · {item.result}{item.location ? ` · ${item.location}` : ''}
              {item.reason && <small>{item.reason}</small>}</li>)}</ul> : <p>无候选素材。</p>}
            {unitIssues.map((issue, i) => <details key={i} open><summary>{issue.code} · {issue.stage}</summary>
              <p>{issue.reason}</p><p>预期 {issue.expected}</p><p>实际 {issue.actual}</p>
              {issue.evidence && <blockquote>{issue.evidence}</blockquote>}
              <p>{issue.replayable ? '可以离线核对' : '需要独立人工观察'}{issue.assetIds.length ? ` · ${issue.assetIds.join('、')}` : ''}</p>
            </details>)}
          </>}</section>
        </div>
        <details><summary>调用、缓存与图片采用记录</summary>
          <p>Token 以阶段实际回传或估算标记为准。Ren’Py 首个有效背景计时记录素材可供读取的时刻。</p>
          <p>首读 {sample.observations?.firstReadableBasis ?? '未评测'} · 首背景 {sample.observations?.firstBackgroundBasis ?? '未评测'}</p>
          <div className="quality-table"><table><thead><tr><th>窗口与阶段</th><th>状态</th><th>请求</th><th>入 / 出 Token</th><th>耗时</th><th>原因</th></tr></thead>
            <tbody>{sample.stages.map((row, i) => <tr key={i}><td>{row.window.join('–')} · {row.stage}</td>
              <td>{row.status}{row.cached ? ' · 缓存' : ''}</td><td>{row.requests}</td>
              <td>{row.inputTokens} / {row.outputTokens} · {row.estimated ? '估算' : '回传或无请求'}</td>
              <td>{row.elapsedMs} ms</td><td>{[row.cacheReason, row.reason].filter(Boolean).join(' · ') || '—'}</td></tr>)}</tbody>
          </table></div>
          {!sample.stages.length && <p>没有可用的文本阶段记录。</p>}
          {sample.observations?.generation?.map((event, i) => <p key={i}>{event.target} · {event.assetId ?? '—'} ·
            {event.reused ? ' 复用' : ''} {event.adopted ? '已采用' : `未采用 · ${event.reason ?? '原因未记录'}`}</p>)}
        </details>
        <PortraitPanel key={`${report.id}/${sample.id}`} sample={sample} busy={busy} save={review => void perform(async () => {
          const result = await api.saveQualityPortraitReview(report.id, sample.id, review);
          if (!result.ok) throw new Error(result.error);
          await adopt(result.data);
        })} />
      </>}
    </>}
  </section>;
}

function PortraitPanel({ sample, busy, save }: { sample: QualitySample; busy: boolean; save: (review: PortraitReview) => void }) {
  const [index, setIndex] = useState(0);
  const pair = sample.portraits[index];
  return <details><summary>立绘人工复核{pair ? `（${sample.portraits.length} 组）` : ''}</summary>
    {pair ? <>
      <label>立绘对 <select value={index} onChange={event => setIndex(Number(event.target.value))}>
        {sample.portraits.map((item, i) => <option key={`${item.characterId}-${item.candidate}`} value={i}>{item.name} · {item.candidate.slice(0, 10)}</option>)}
      </select></label>
      <PortraitForm key={pair.characterId + pair.candidate} pair={pair} busy={busy} save={save}
        previous={sample.portraitReviews.find(review => review.characterId === pair.characterId &&
          review.baseline === pair.baseline && review.candidate === pair.candidate)} />
    </> : <p>没有可对照的已确认基准图和重画候选。</p>}
  </details>;
}

function PortraitForm({ pair, previous, busy, save }: { pair: QualitySample['portraits'][number]; previous?: PortraitReview;
  busy: boolean; save: (review: PortraitReview) => void }) {
  const [axes, setAxes] = useState<PortraitReview['axes']>(() => previous?.axes ??
    Object.fromEntries(PORTRAIT_AXES.map(axis => [axis, 'unknown'])) as PortraitReview['axes']);
  const [reviewer, setReviewer] = useState(previous?.reviewer ?? '');
  const [note, setNote] = useState(previous?.note ?? '');
  return <form className="quality-portrait-form" onSubmit={event => {
    event.preventDefault();
    save({ characterId: pair.characterId, baseline: pair.baseline, candidate: pair.candidate, axes,
      note: note.trim(), reviewer: reviewer.trim(), origin: 'manual' });
  }}>
    <div className="quality-portrait-pair">{[[pair.baselinePreview, '基准图', pair.baseline], [pair.candidatePreview, '重画候选', pair.candidate]].map(([src, label, hash]) =>
      <figure key={hash}>{src ? <img src={src} alt={label} /> : <div className="quality-placeholder">报告未包含预览</div>}
        <figcaption>{label} · {hash?.slice(0, 12)}</figcaption></figure>)}</div>
    <div className="quality-axes">{PORTRAIT_AXES.map(axis => <label key={axis}>{labels[axis]}
      <select value={axes[axis]} onChange={event => setAxes({ ...axes, [axis]: event.target.value as PortraitReview['axes'][typeof axis] })}>
        <option value="unknown">证据不足</option><option value="match">一致</option><option value="mismatch">有冲突</option>
      </select></label>)}</div>
    <label>审核人 <input value={reviewer} onChange={event => setReviewer(event.target.value)} required /></label>
    <label>证据与说明 <textarea value={note} onChange={event => setNote(event.target.value)} required /></label>
    <button className="btn btn-primary" disabled={busy || !reviewer.trim() || !note.trim()}>保存为新报告</button>
  </form>;
}
