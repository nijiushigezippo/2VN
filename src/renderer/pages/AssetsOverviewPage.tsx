import { outdatedShots } from '@shared/cg-references';
import { inspectBackgrounds } from '@shared/scene-audit';
import { readerCoverage, type ReaderCoverage } from '@shared/reader-coverage';
import { inspectTimeline } from '@shared/scene-timeline';
import { compileSceneTimeline } from '@shared/presentation-scene';
import { useGalleryWindow } from '../hooks/useGalleryWindow';
import { motion } from 'motion/react';
import { motionTokens } from '../arc/motion-tokens';
import { LockKeyhole, EyeOff } from 'lucide-react';
import { galleryVisibility, spoilerEnabled } from '@shared/spoiler-protection';
import { projectInstance } from '@shared/reading-progress';
import React, { useState } from 'react';
import type { Character, Project, Scene } from '@shared/schema';
import { artImage, artPrompt } from '@shared/art-workbench';
import { portraitPriorities, portraitDemand, useReason, idlePortraits } from '@shared/portrait-demand';
import { ArtDialog, artStatus, PreviewImage, type ArtActions } from '../components/ArtCard';
import { WorkspaceIcon } from '../components/WorkspaceIcon';

const labels = { characters: '角色立绘', background: '场景背景', illustration: '重点特写与插画' };
type Tab = keyof typeof labels;
type Entry = Character | Scene;

// Fade once per asset per app session, including after returning from the reader.
// A virtualized card may remount hundreds of times while scrolling.
const revealed = new Set<string>();
function GalleryImage({token,...props}: React.ComponentProps<typeof PreviewImage> & {token?:string}) {
  return <PreviewImage {...props} onLoad={event=>{
    if (!token || revealed.has(token)) return;
    revealed.add(token);
    event.currentTarget.classList.add('gallery-reveal');
  }}/>;
}

function title(row: Entry) {
  return 'visualDesign' in row ? row.name : (row.type === 'illustration' ? row.closeupFocus : row.location) || row.summary || row.id;
}


export function AssetGallery({ project, art, selected, merge, renderCharacter, renderScene, onReadAt, onPrioritize,
  skipped, repairing, notices, repairTools, onRetryDialogue }: {
  onRetryDialogue: (id:string)=>void;
  project: Project;
  art: ArtActions;
  selected: Set<string>;
  merge: React.ReactNode;
  renderCharacter: (row: Character, actions: ArtActions) => React.ReactNode;
  renderScene: (row: Scene, actions: ArtActions) => React.ReactNode;
  onReadAt: (index: number) => void;
  onPrioritize: (ids: string[]) => void;
  skipped: Map<string, string>;
  repairing: Set<string>;
  repairTools?: (kind:'portrait'|'background'|'illustration')=>React.ReactNode;
  notices: Partial<Record<Tab, React.ReactNode>>;
}) {
  const storageKey = 'editor.tab.' + project.id;
  const [tab, setTab] = useState<Tab>(() => {
    const saved = sessionStorage.getItem(storageKey);
    return saved === 'background' || saved === 'illustration' ? saved : 'characters';
  });
  const [showTimeline,setShowTimeline] = useState(false);
  const [useFilter, setUseFilter] = useState('');
  const [cleanup, setCleanup] = useState<Character[]>();
  const [review, setReview] = useState<string>();
  const [filter, setFilter] = useState('');
  const [query, setQuery] = useState('');
  const [edit, setEdit] = useState<{ id:string; quick:boolean; concealImage:boolean }>();
  const [gate, setGate] = useState<{id:string; quick:boolean}>();
  const [confirmOff, setConfirmOff] = useState(false);
  const hideFuture = spoilerEnabled(project);
  const index = project.readingProgress.paragraphIdx;
  const visibility = React.useMemo(()=>hideFuture ? galleryVisibility(project) : null,[project,hideFuture]);
  const groups = {
    characters: project.characters,
    background: project.scenes.filter(s => s.type === 'background'),
    illustration: project.scenes.filter(s => s.type === 'illustration')
  };
  const entries: Entry[] = groups[tab];
  const changed=React.useMemo(()=>tab==='illustration'?outdatedShots(project):undefined,[tab,project]);
  const backgrounds=React.useMemo(()=>tab==='background' && !hideFuture ? inspectBackgrounds(project) : null,
    [tab,hideFuture,project]);
  const uses = tab === 'characters' && !hideFuture ? portraitDemand(project) : undefined;
  const scores = uses && portraitPriorities(uses,index);
  const used = groups.characters.filter(c=>uses?.get(c.id)?.pages.length);
  const unused = groups.characters.filter(c=>c.basePortrait && !uses?.get(c.id)?.pages.length);
  const reviewActor = groups.characters.find(c=>c.id===review);
  const candidates = cleanup ? idlePortraits(project) : [];
  const active = entries.find(row => row.id === edit?.id);
  const pending = entries.find(row=>row.id===gate?.id);
  const actions:ArtActions = { ...art, editor: { close: () => setEdit(undefined), quick: !!edit?.quick,
    protected:hideFuture, concealImage:!!edit?.concealImage,
    reveal:()=>setEdit(prev=>prev && {...prev,concealImage:false,quick:false}) } };
  const enter = (concealImage:boolean, quick=false) => {
    if(pending) setEdit({id:pending.id,quick,concealImage});
    setGate(undefined);
  };
  const needle = query.trim().toLowerCase();
  function cardStatus(row:Entry) {
    if ('visualDesign' in row && row.readingRole?.photo) return {row,status:'个人形象'};
    const status = artStatus(project, row, art);
    if ('type' in row && status!=='生成中' && changed?.has(row.id)) return {row,status:'参考已更新'};
    if (!artImage(row) && 'type' in row && status !== '生成中' && status !== '生成失败') {
      if (repairing.has(row.id)) return { row, status: '待修复' };
      if (row.promptRepairFailed || row.closeupBeat?.issue && !row.prompt.trim()) return { row, status: '复核未通过' };
      if (row.closeup && !row.prompt.trim() && row.promptStatus==='unreviewed') return {row,status:'待补提示词'};
      if (row.closeupBeat?.reviewed && row.prompt.trim() && status==='未生成' && !skipped.has(row.id)) return {row,status:'提示词就绪'};
    }
    return { row, status: status === '未生成' && 'type' in row
      ? skipped.has(row.id) ? !row.prompt.trim() && row.promptStatus==='unreviewed' ? '待补提示词' : '待复核' : row.closeup && row.promptStatus !== 'approved' && row.prompt ? '待确认' : status
      : status };
  }
  const cards = entries.map((row,i)=>{
    const state=visibility?.state(row) ?? 'open';
    const portrait='visualDesign' in row;
    const tag=(portrait ? '角色' : row.type==='background' ? '场景' : '插画')+' '+String(i+1).padStart(2,'0');
    const name=!visibility ? title(row) : state==='open' ? visibility.title(row) || tag : tag;
    return { ...cardStatus(row), name, state, order:i };
  });
  const unlocked=cards.filter(c=>c.state==='open').length;
  const visible = cards.filter(({ row, status, name, state }) => {
    if (filter === 'unlocked' ? state!=='open' : filter==='locked' ? state==='open' :
        filter === 'other' ? selected.has(row.id) : filter && status !== filter) return false;
    if (hideFuture) return !needle || name.toLowerCase().includes(needle);
    const demand = uses?.get(row.id);
    if (demand && useFilter && !(useFilter === 'used' ? demand.pages.length :
      useFilter === 'issues' ? demand.issues.length : useFilter === 'duplicate' ? demand.duplicate :
      useFilter === 'unused' ? artImage(row) && !demand.pages.length : !demand.pages.length && !artImage(row))) return false;
    const terms = 'visualDesign' in row ? [...row.aliases, ...(row.resolvedAliases ?? [])] : [row.location, row.summary];
    return !needle || [title(row), ...terms].join(' ').toLowerCase().includes(needle);
  });
  const viewport = useGalleryWindow(visible.length, tab);
  const eligible = visible.filter(({ row }) => !artImage(row) && art.eligible.has(row.id) && art.running !== row.id)
    .map(({ row }) => row.id);
  const reset = () => { setUseFilter(''); setFilter(''); setQuery(''); };
  return <section className="editor-gallery">
    <div className="editor-tabs" aria-label="素材分类">
      {(Object.keys(labels) as Tab[]).map(key =>
        <button key={key} aria-pressed={tab === key} onClick={() => {
          sessionStorage.setItem(storageKey, key);
          setTab(key);
          reset();
        }}>{labels[key]} · {groups[key].length}
          {tab === key && <motion.i className="tab-line" layoutId="gallery-line" transition={motionTokens.spring.snappy}/>}
        </button>)}
    </div>
    <div className="editor-controls">
      <input type="search" placeholder={hideFuture ? '搜索已解锁名称或编号' : tab === 'characters' ? '搜索角色或别名' : '搜索名称或剧情'} aria-label="搜索素材"
        value={query} onChange={e => setQuery(e.target.value)} />
      <select aria-label="筛选素材" value={filter} onChange={e => setFilter(e.target.value)}>
        <option value="">全部状态</option>
        {hideFuture && <><option value="unlocked">仅看已解锁</option><option value="locked">仅看未解锁</option></>}
        {Array.from(new Set([...cards.map(c => c.status), filter])).filter(v => v && !['other','locked','unlocked'].includes(v)).map(v =>
          <option key={v}>{v}</option>)}
        {!hideFuture && tab === 'characters' && <option value="other">其他已收录角色</option>}
      </select>
      <span className="muted">{visible.length} / {entries.length}</span>
      <label className="mode-line"><input type="checkbox" checked={hideFuture}
        onChange={e => { if(e.target.checked) { art.setProtection(true); reset(); } else setConfirmOff(true); }}/>
        防剧透{hideFuture && <small>已解锁 {unlocked} / {entries.length}</small>}</label>
      <div className="editor-spacer"/>
      {repairTools?.(tab==='characters'?'portrait':tab)}
      {tab === 'characters' && !hideFuture && merge}
      {tab === 'background' && !hideFuture && <button className="btn btn-ghost" onClick={()=>setShowTimeline(true)}>场景关联</button>}
      {!!eligible.length && <button className="btn" disabled={art.busy} onClick={() => onPrioritize(eligible)}>
        优先生成 · {eligible.length}</button>}
    </div>
    {tab==='illustration' && cards.some(c=>c.status==='参考已更新') &&
      <div className="gallery-privacy">部分特写的参考图或选角有变化。原图会保留，不会自动扣费。
        <button className="link-button" onClick={()=>{setFilter('参考已更新');setQuery('');}}>查看相关特写</button>
      </div>}
    {hideFuture && <div className="gallery-privacy"><EyeOff size={15}/>未读画面与名称已隐藏，仍可编辑提示词、生成或重绘。关闭防剧透可使用完整管理工具。</div>}
    {uses && <div className="portrait-usage">
      <select aria-label="筛选立绘用途" value={useFilter} onChange={e=>setUseFilter(e.target.value)}>
        <option value="">全部角色</option><option value="used">参与演出</option>
        <option value="unused">已有图未出场</option><option value="idle">暂不作画</option>
        <option value="issues">待核对白</option><option value="duplicate">同名待核对</option>
      </select>
      <span>当前分析结果 · 预计出场 {used.length} 人 · 已有图 {used.filter(c=>c.basePortrait).length} 人</span>
      <span>有图未安排 {unused.length} 人</span>
      {!!unused.length && <button className="btn btn-ghost btn-mini"
        disabled={art.busy || !art.removeIdle} onClick={()=>setCleanup([])}>检查闲置立绘</button>}
    </div>}
    {!hideFuture && notices[tab]}
    {!visible.length && <div className="editor-empty">{entries.length
      ? <>没有匹配的素材 <button className="link-button" onClick={reset}>清除筛选</button></>
      : '暂无' + labels[tab]}</div>}
    <div key={tab} className={'asset-gallery ' + tab} ref={viewport.ref}
      style={{paddingTop:viewport.top,paddingBottom:viewport.bottom}}>{visible.slice(viewport.start, viewport.end).map(({ row, status, state, name, order }) => {
      const portrait = 'visualDesign' in row;
      const image = (portrait && row.readingRole?.photo) || artImage(row);
      const locked=state!=='open';
      const open = (quick = false) => locked ? setGate({ id:row.id, quick }) : setEdit({ id: row.id, quick, concealImage:false });
      return <article key={row.id} data-status={status} data-visibility={state}>
        <button className="art-preview" aria-label={'编辑' + name} onClick={() => open()}>
          {locked ? <span className="art-veil" data-tint={order%4}>
            <span><LockKeyhole size={14}/>{state==='near'?'即将解锁':'阅读后解锁'}</span>
          </span> : image ? <GalleryImage image={image} portrait={portrait} name={name}
            token={hideFuture ? projectInstance(project)+'/'+row.id : undefined}/>
            : <WorkspaceIcon name={portrait ? 'user' : 'image'}/>}
        </button>
        <div className="editor-caption">
          <strong title={name}>{name}</strong>
          <span className="art-state" data-status={status}>{status}</span>
        </div>
        {!portrait && row.type==='background' && backgrounds &&
          <div className="portrait-note"><span title={backgrounds.reasons.get(row.id)}>{backgrounds.reasons.get(row.id)}</span></div>}
        {portrait && uses && <div className="portrait-note">
          <span title={'原文出现 '+uses.get(row.id)!.occurrences+' 次 · 对白 '+uses.get(row.id)!.speeches+' 次 · '+useReason(uses.get(row.id)!)}>
            {scores?.get(row.id) ? (scores.get(row.id)!>100?'当前':scores.get(row.id)!>=50?'高频':scores.get(row.id)!>=25?'常驻':'配角')+' · ' : ''}
            {useReason(uses.get(row.id)!)}</span>
          {!!uses.get(row.id)?.issues.length && <button className="link-button" onClick={()=>setReview(row.id)}>核对</button>}
          {uses.get(row.id)?.duplicate && <small title="同名可能是不同人物，可在角色合并中核对">同名</small>}
        </div>}
        {!hideFuture && !portrait && row.type === 'illustration' && <>
          <p title={row.summary}>{row.summary}</p>
          <button className="link-button" disabled={art.busy || row.paragraphStartIdx >= project.novel.paragraphs.length}
            onClick={() => onReadAt(row.paragraphStartIdx)}>在经典阅读器查看第 {row.paragraphStartIdx + 1} 段</button>
        </>}
        <div className="art-actions">
          <button className="btn btn-ghost" onClick={() => open()}>编辑</button>
          <button className="btn" disabled={art.busy || status === '生成中'}
            onClick={() => open(!repairing.has(row.id) && !skipped.has(row.id) && !(portrait && row.visualDesign.pendingPortraitReview) && !!(row.artDraft ?? artPrompt(row)).trim())}>
            {image ? '重绘' : repairing.has(row.id) || skipped.has(row.id) ? '查看详情' : portrait && row.visualDesign.pendingPortraitReview ? '查看修复稿' : artPrompt(row).trim() ? '生成' : '补充提示词'}</button>
        </div>
      </article>;
    })}</div>
    {confirmOff && <ArtDialog title="关闭本作品的防剧透？" close={()=>setConfirmOff(false)}>
      <p>将显示全部图片、名称和剧情信息。只想修改一张图片时，可保留防剧透并点击卡片上的编辑。</p>
      <div className="art-actions"><button className="btn" onClick={()=>setConfirmOff(false)}>保留防剧透</button>
        <button className="btn btn-accent" onClick={()=>{setConfirmOff(false); reset(); art.setProtection(false);}}>显示全部素材</button>
      </div>
    </ArtDialog>}
    {pending && <ArtDialog title="这项素材涉及未读剧情" close={()=>setGate(undefined)}>
      <p>提示词可能透露情节。只编辑提示词时，原图与生成结果会继续隐藏。关闭后恢复遮挡，阅读进度不变。</p>
      <div className="art-actions">
        <button className="btn btn-ghost" onClick={()=>setGate(undefined)}>取消</button>
        <button className="btn" onClick={()=>enter(false)}>仅查看此项</button>
        <button className="btn btn-accent" onClick={()=>enter(true)}>只编辑提示词</button>
        {gate?.quick && <button className="btn" disabled={art.busy || art.running===pending.id}
          onClick={()=>enter(true,true)}>按当前提示词生成并遮图</button>}
      </div>
      {gate?.quick && <p className="muted">确认生成会调用已配置的生图服务，可能产生费用。</p>}
    </ArtDialog>}
    {showTimeline && backgrounds && <SceneInspector stats={backgrounds} project={project} close={()=>setShowTimeline(false)}
      read={i=>{setShowTimeline(false);onReadAt(i);}}/>}
    {reviewActor && uses && <ArtDialog title={'核对对白 · ' + reviewActor.name} close={()=>setReview(undefined)}>
      <p>以下段落的说话人标注未能用于演出。重新分析会将对应段落及上下文发送至已配置的文本服务，可能计费。</p>
      <div className="portrait-list">{uses.get(reviewActor.id)!.issues.map(i=>{
        const p = project.novel.paragraphs[i];
        return <section key={p.id}><p>第 {i+1} 段 · {p.text}</p>
          <button className="btn" disabled={art.busy || !project.dialogueLines.some(l=>l.paragraphId===p.id)}
            onClick={()=>{setReview(undefined); onRetryDialogue(p.id);}}>重新分析本段</button></section>;
      })}</div>
    </ArtDialog>}
    {cleanup && <ArtDialog title="检查闲置立绘" close={()=>setCleanup(undefined)}>
      <p>按目前已分析的原文筛选。后续章节可能出现新对白。仅列出无演出需求、无关联依赖的自动生成图片，保留角色与提示词。</p>
      <div className="portrait-list">{!candidates.length && <p>暂无可清理的自动立绘。</p>}
        {candidates.map(c=><label key={c.id}><input type="checkbox" checked={cleanup.includes(c)}
          onChange={e=>setCleanup(e.target.checked ? [...cleanup,c] : cleanup.filter(other=>other!==c))}/>
          <PreviewImage image={c.basePortrait!} portrait name={c.name} size={100}/>
          {c.name} · {useReason(uses!.get(c.id)!)}</label>)}</div>
      <p>将移除所选立绘原图及抠图。保存后无法通过历史版本找回，建议先另存副本。</p>
      <div className="art-actions"><button className="btn" onClick={()=>setCleanup(undefined)}>取消</button>
        <button className="btn btn-ghost" disabled={!cleanup.length || !art.removeIdle || cleanup.some(c=>!candidates.includes(c))}
          onClick={()=>{if (window.confirm('确认从作品移除所选的 ' + cleanup.length + ' 张立绘及其抠图？') &&
            art.removeIdle?.(cleanup)) setCleanup(undefined);}}>移除所选 · {cleanup.length}</button></div>
    </ArtDialog>}
    {active && ('visualDesign' in active ? renderCharacter(active, actions) : renderScene(active, actions))}
  </section>;
}

function PageCoverage({project,read}:{project:Project;read:(i:number)=>void}) {
  const [result,setResult]=useState<ReaderCoverage>();
  const [failed,setFailed]=useState(false);
  React.useEffect(()=>{
    setResult(undefined);
    setFailed(false);
    const scan=readerCoverage(project);
    let timer:number;
    const step=()=>{
      try {
        const next=scan.next();
        if(next.done) setResult(next.value);
        else timer=window.setTimeout(step,8);
      } catch { setFailed(true); }
    };
    timer=window.setTimeout(step,25);
    return ()=>window.clearTimeout(timer);
  },[project]);
  if(failed) return <p role="alert">逐页检查未完成，请重新打开场景关联。</p>;
  if(!result) return <p role="status">正在按 Ren’Py 分页检查全书背景…</p>;
  const {covered,missing,excluded,gaps}=result;
  return <>
    <p>预计背景覆盖 {covered+missing ? (100*covered/(covered+missing)).toFixed(1)+'%' : '—'} · 安全图 {missing} 页 · 已排除留黑、特写和其他演出 {excluded} 页</p>
    {!!(covered+missing) && <p>{covered/(covered+missing)<0.95 ? '未达到 95% 试验目标，请检查未定场区间和待生成图片。' : '预计覆盖达到 95% 试验目标。'}{gaps.length>0 && ' 仍有连续占位需要核对。'}</p>}
    {!!gaps.length && <details className="repair-list">
      <summary>连续使用安全图至少 8 页 · {gaps.length} 处</summary>
      <div>{gaps.map((g,i)=><section key={i}>
        <button className="link-button" onClick={()=>read(g.start)}>第 {g.start+1}–{g.end} 段</button>
        <small>{g.pages} 页 · {g.reason}</small>
      </section>)}</div>
    </details>}
  </>;
}

function SceneInspector({project,stats,close,read}:{project:Project;stats:ReturnType<typeof inspectBackgrounds>;close:()=>void;read:(i:number)=>void}) {
  const audit=React.useMemo(()=>inspectTimeline(project),[project]);
  const spans=compileSceneTimeline(project).spans;
  const scenes=new Map(project.scenes.map(s=>[s.id,s]));
  const labels={current:'现场',flashback:'回忆',reported:'转述',dream:'梦境',mentioned:'提及'};
  const [page,setPage]=useState(0);
  return <ArtDialog title="场景关联" close={close}>
    <div className="repair-counts">
      <span>已定位段落<b>{stats.assigned} / {stats.eligible}</b></span>
      <span>专属背景覆盖<b>{stats.eligible ? Math.round(100*stats.covered/stats.eligible)+'%' : '—'}</b></span>
      <span>已定位缺图<b>{stats.missing}</b></span>
    </div>
    <p>按非留黑段落的段末统计，临时借图不计入专属背景。{stats.pending.length} 处地点可复核，{stats.duplicates.size} 条同段重复记录不重复作画。</p>
    <PageCoverage project={project} read={read}/>
    <p>全书 {spans.length} 个区间 · 模型编排 {spans.filter(s=>s.directed).length} 个 · {audit.fixes} 处可本地修复。打开「一键修复」可按范围恢复地点或补图。</p>
    {!!audit.issues.length && <details className="repair-list" open={!!audit.fixes}>
      <summary>剧情与背景核对 · {audit.issues.length} 条提示</summary>
      <div>{audit.issues.map((issue,i)=><section key={i}><b>第 {issue.start+1} 段</b><small>{issue.message}</small></section>)}</div>
    </details>}
    <div className="repair-list"><div>
      {spans.slice(page*30,page*30+30).map(s=>{
        const scene=s.sceneId && scenes.get(s.sceneId);
        return <section key={s.start}>
          <button className="link-button" onClick={()=>read(s.from)}>第 {s.from+1}{s.to>s.from+1?' – '+s.to:''} 段</button>
          <b>{labels[s.frame]} · {scene ? scene.location : s.setting?.place ?? (s.kind==='blank'?'留黑':'待确认')}</b>
          <small>{scene ? (scene.image ? '已有背景' : '暂无专属背景') : s.reason}
            {s.directed && scene && ' · '+s.reason}
            {s.setting?.near && ' · 邻近地点 '+s.setting.near}</small>
        </section>;
      })}
    </div></div>
    <div className="art-actions">
      <button className="btn btn-ghost" disabled={!page} onClick={()=>setPage(page-1)}>上一页</button>
      <span>{page+1} / {Math.max(1,Math.ceil(spans.length/30))}</span>
      <button className="btn btn-ghost" disabled={(page+1)*30>=spans.length} onClick={()=>setPage(page+1)}>下一页</button>
    </div>
  </ArtDialog>;
}
