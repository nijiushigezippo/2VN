import React, { useMemo, useState } from 'react';
import type { Project, SceneEvidenceRef } from '@shared/schema';
import { activeWorld, worldLocationId, worldRecordId, worldSource } from '@shared/worldbible';
import { exactSourceQuoteEnd } from '@shared/presentation-scene';
import type { WorldKindName, WorldProposalInput } from '@shared/worldbible-schema';
import { getAssetDisplayDataUrl } from '@shared/portrait-cutout';
import { resolveApprovedBase } from '@shared/visual-workflow';
import './worldbible.css';

type Relation = WorldProposalInput['relation'];
const relationName = { same: '同一身份', distinct: '不同身份', parent: '上级地点' };
const linkStatus = { candidate: '待核对', confirmed: '已确认', rejected: '已撤销或拒绝' };

interface Props {
  project: Project;
  modelAvailable: boolean;
  onScan: () => Promise<void>;
  onRefine: (candidateId?: string, retry?: boolean) => Promise<void>;
  onEnable: (enabled: boolean) => void;
  onReview: (link: string, status: 'confirmed' | 'rejected') => void;
  onLink: (kind: WorldKindName, relation: Relation, from: string, to: string, proof: SceneEvidenceRef) => void;
}

export function WorldBiblePage({ project, modelAvailable, onScan, onRefine, onEnable, onReview, onLink }: Props) {
  const [show, setShow] = useState(false);
  const [kind, setKind] = useState<WorldKindName>('character');
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const state = project.worldBible?.source === worldSource(project) ? project.worldBible : undefined;
  const enabled = !!activeWorld(project);
  const filter = query.normalize('NFKC').trim().toLowerCase();
  const passes = (name: string) => name.normalize('NFKC').toLowerCase().includes(filter);
  const candidates = state?.candidates ?? [];
  const filtered = candidates.filter(item => item.kind === kind && passes(item.name));
  const candidate = filtered.find(item => item.id === chosen) ?? filtered[0];
  const related = candidate && candidates.filter(row => candidate.cooccurrences.includes(row.id));
  const identities = project.storyState?.identities ?? [];
  const records = useMemo(() => ({
    character: project.characters.map(row => ({ id: row.id, name: row.name, aliases: row.aliases,
      refs: identities.filter(ref => ref.characterId === row.id).map(ref => ref.evidence),
      thumb: resolveApprovedBase(project, row), description: identities.some(ref =>
        ref.characterId === row.id && ref.presence === 'present') ? '有出场证据' : '仅提及或暂无出场证据' })),
    location: project.scenes.filter(row => row.type === 'background').map(row => ({
      id: row.id, name: row.location || '地点未知', aliases: row.locationAliases ?? [], refs: row.evidenceRefs, thumb: row.image,
      description: [worldLocationId(project, row, project.novel.fullText.length) ?? '未确认 Location ID',
        row.environment?.timeOfDay || row.timeOfDay, row.environment?.weather,
        row.narrativeFrame ?? 'current', row.image ? '有背景图' : '暂无背景图'].filter(Boolean).join(' · ')
    }))
  }), [project, identities]);
  const totals = state?.processed.reduce((sum, batch) => ({
    requests: sum.requests + batch.stats.requests, input: sum.input + batch.stats.inputTokens,
    output: sum.output + batch.stats.outputTokens, estimated: sum.estimated || batch.stats.estimated,
    ms: sum.ms + batch.stats.elapsedMs
  }), { requests: 0, input: 0, output: 0, estimated: false, ms: 0 });
  const numberOf = (type: WorldKindName) => candidates.filter(row => row.kind === type).length;
  const end = project.novel.fullText.length;
  const activeLocations = new Set(project.scenes.flatMap(row => row.type === 'background' ?
    worldLocationId(project, row, end) ?? [] : []));
  const candidateHasRecord = candidate && records[kind].some(row => (row.name === candidate.name || row.aliases.includes(candidate.name)) &&
    row.refs.some(ref => ref.quote.includes(candidate.name) && exactSourceQuoteEnd(project, ref) !== null));
  const analyze = async (task: () => void | Promise<void>) => {
    setBusy(true); setError('');
    try { await task(); } catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); }
    finally { setBusy(false); }
  };
  const links = state?.links.filter(link => link.kind === kind && (passes(link.from.name) || passes(link.to.name))) ?? [];
  const confirmed = identities.filter(row => row.presence !== 'unknown').map(row => row.characterId);
  const confirmedPeople = new Set(confirmed).size;
  return <section className="page worldbible-page">
    <header className="world-header"><div><h1>全书设定库</h1><p>{project.name}</p></div>
      {show && <div className="world-actions">
        <button className="btn" disabled={busy || !enabled} onClick={() => void analyze(() => onEnable(false))}>停用索引</button>
        <button className="btn btn-primary" disabled={busy} onClick={() => void analyze(onScan)}>{enabled ? '核对本地索引' : '启用并扫描'}</button>
        <button className="btn" disabled={busy || !enabled || !modelAvailable}
          onClick={() => void analyze(() => onRefine())}>用文本模型核对下一批</button>
      </div>}
    </header>
    {!show ? <div className="world-notice">
      <h2>全书证据含后续剧情</h2>
      <p>人物真名、地点、原文引文及素材可能揭露尚未阅读的内容。</p>
      <button className="btn btn-primary" onClick={() => setShow(true)}>查看含剧透内容</button>
    </div> : <>
      <p className="world-muted">本地预扫描不调用模型。文本核对每次最多 1 个请求，只发送代表性证据片段。</p>
      {error && <p role="alert" className="world-error">{error}</p>}
      <div className="world-stats">
        <div><span>已建立本地章节索引</span><strong>{state ? `${state.chapters.length} / ${project.novel.chapters.length}` : '未启用'}</strong></div>
        <div><span>人物候选 / 已识别档案</span><strong>{numberOf('character')} / {confirmedPeople}</strong></div>
        <div><span>地点候选 / 已有地点 ID</span><strong>{numberOf('location')} / {activeLocations.size}</strong></div>
        <div><span>待核对关联</span><strong>{state?.links.filter(row => row.status === 'candidate').length ?? 0}</strong></div>
        <div><span>模型请求 / 缓存命中</span><strong>{totals?.requests ?? 0} / {state?.cacheHits ?? 0}</strong></div>
        <div><span>{totals?.estimated ? '输入 / 输出 Token（含估算）' : '输入 / 输出 Token'}</span><strong>
          {totals?.requests ? `${totals.input} / ${totals.output}` : '未调用'}</strong></div>
      </div>
      <div className="world-tabs" aria-label="设定库分类">
        <button className="btn" aria-pressed={kind === 'character'} onClick={() => { setKind('character'); setChosen(''); }}>人物注册表</button>
        <button className="btn" aria-pressed={kind === 'location'} onClick={() => { setKind('location'); setChosen(''); }}>地点注册表</button>
        <label>搜索 <input value={query} onChange={event => setQuery(event.target.value)} placeholder={kind === 'character' ? '姓名或称谓' : '地点名'} /></label>
      </div>
      <div className="world-grid">
        <section className="world-panel"><h2>原文候选</h2><p className="world-muted">{filtered.length} 项 · 词频和共现供核对</p>
          <div className="world-list">{filtered.slice(0, 160).map(row => <button type="button" key={row.id}
            aria-pressed={candidate?.id === row.id} onClick={() => setChosen(row.id)}>
            <span>{row.name}</span><small>{row.ambiguous ? '存在歧义 · ' : ''}{row.count} 次 · {row.mentions[0].paragraphId}</small>
          </button>)}</div>
          {filtered.length > 160 && <p className="world-muted">搜索可查看其余候选。</p>}
        </section>
        <section className="world-panel"><h2>原文证据</h2>{candidate ? <>
          <h3>{candidate.name}</h3>
          <p>{candidate.ambiguous ? '歧义称谓，需按上下文辨认'
            : candidateHasRecord ? '已有档案及原文证据' : '待当前窗口确认的称谓'}</p>
          {candidate.mentions.map(item => <blockquote key={`${item.paragraphId}:${item.start}`}>
            <small>{item.paragraphId} · {item.start}–{item.end}</small><span>{item.quote}</span>
          </blockquote>)}
          {!!related?.length && <p>同段共现 {related.map(row => row.name).join('、')}</p>}
          <button className="btn" disabled={busy || !modelAvailable || !enabled}
            onClick={() => void analyze(() => onRefine(candidate.id, true))}>重新分析此候选</button>
        </> : <p className="world-muted">扫描后可在这里查阅原文证据。</p>}</section>
        <section className="world-panel"><h2>已有档案与素材</h2>
          <div className="world-records">{records[kind].filter(r => passes(r.name) || r.aliases.some(passes)).slice(0, 100).map(row => {
            const canonical = worldRecordId(project, kind, row.id, end);
            return <div className="world-card" key={row.id}>
              {row.thumb && <img loading="lazy" src={getAssetDisplayDataUrl(row.thumb)} alt={row.name} />}
              <div><strong>{row.name}</strong><small>{row.id}{canonical !== row.id && ` → ${canonical}`}</small>
                <p>{row.description}</p>
                {!!row.aliases.length && <p>档案别名 {row.aliases.join('、')}</p>}
                {row.thumb?.meta?.id && <small>素材 {row.thumb.meta.id}{row.thumb.meta.reusedFromSceneId && ` · 复用自 ${row.thumb.meta.reusedFromSceneId}`}</small>}
                {row.refs.length > 0 && <details><summary>档案证据 · {row.refs.length}</summary>
                  {row.refs.slice(0, 15).map((ref, i) => <blockquote key={i}><small>{ref.paragraphId}</small>{ref.quote}</blockquote>)}</details>}
              </div>
            </div>;
          })}</div>
          {kind === 'location' && <p className="world-muted">已采用复用背景 {project.scenes.filter(scene => scene.image?.meta?.reusedFromSceneId).length} 处</p>}
        </section>
      </div>
      <details className="world-panel" open={links.length > 0}>
        <summary>{kind === 'character' ? '人物身份关联' : '地点关联与层级'} · {links.length}</summary>
        {links.slice(0, 80).map(link => <div className="world-link" key={link.id}><div>
          <strong>{link.from.name} → {link.to.name}</strong> · {relationName[link.relation]} · {linkStatus[link.status]}
          <blockquote><small>{link.proof.paragraphId} · 披露偏移 {link.reveal}</small>{link.proof.quote}</blockquote>
        </div><div className="world-actions">
          {link.status !== 'confirmed' && <button className="btn" disabled={busy || !enabled}
            onClick={() => void analyze(() => onReview(link.id, 'confirmed'))}>确认</button>}
          {link.status !== 'rejected' && <button className="btn" disabled={busy || !enabled}
            onClick={() => void analyze(() => onReview(link.id, 'rejected'))}>{link.status === 'confirmed' ? '撤销关联' : '拒绝'}</button>}
        </div></div>)}
        {enabled && <WorldLinkForm key={kind} kind={kind} records={records[kind]} pending={busy}
          save={(relation, from, to, proof) => void analyze(() => onLink(kind, relation, from, to, proof))} />}
      </details>
      <details className="world-panel"><summary>模型批次与人工修改记录</summary>
        <p>按章节取样。累计耗时 {totals?.requests ? `${(totals.ms / 1000).toFixed(2)} 秒` : '未测'}。</p>
        {state?.processed.slice().reverse().map((entry, i) => <p key={i}>{entry.label} ·
          {entry.status === 'done' ? '已核对' : '失败，可核对指定候选'} · {entry.stats.requests} 请求 ·
          {entry.stats.inputTokens} / {entry.stats.outputTokens} Token · {entry.stats.elapsedMs} ms · {entry.rejected} 项未通过</p>)}
        {state?.changes.slice(-16).reverse().map(entry => <p key={entry.id}>
          {entry.linkId} · {linkStatus[entry.status]} · {new Date(entry.at).toLocaleString('zh-CN')}</p>)}
      </details>
    </>}
  </section>;
}

function WorldLinkForm({ kind, records, pending, save }: { kind: WorldKindName; records: Array<{ id: string; name: string }>; pending: boolean;
  save: (relation: Relation, from: string, to: string, proof: SceneEvidenceRef) => void }) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [relation, setRelation] = useState<Relation>('same');
  const [paragraphId, setParagraph] = useState('');
  const [quote, setQuote] = useState('');
  return <form className="world-link-form" onSubmit={event => {
    event.preventDefault(); save(relation, from, to, { paragraphId: paragraphId.trim(), quote });
  }}>
    <h3>人工关联</h3>
    <label>原档案 <select value={from} onChange={event => setFrom(event.target.value)} required>
      <option value="">选择档案</option>{records.map(row => <option value={row.id} key={row.id}>{row.name} · {row.id}</option>)}
    </select></label>
    <label>主身份或关联地点 <select value={to} onChange={event => setTo(event.target.value)} required>
      <option value="">选择档案</option>{records.filter(row => row.id !== from).map(row =>
        <option value={row.id} key={row.id}>{row.name} · {row.id}</option>)}</select></label>
    <label>关系 <select value={relation} onChange={event => setRelation(event.target.value as Relation)}>
      <option value="same">同一身份</option><option value="distinct">不同身份</option>
      {kind === 'location' && <option value="parent">上级地点</option>}
    </select></label>
    <label>段落 ID <input value={paragraphId} onChange={event => setParagraph(event.target.value)} placeholder="p-12" required /></label>
    <label>唯一逐字引文 <textarea value={quote} onChange={event => setQuote(event.target.value)} maxLength={400} required /></label>
    <button type="submit" className="btn btn-primary" disabled={pending || !to || !from || to === from}>保存关联</button>
  </form>;
}
