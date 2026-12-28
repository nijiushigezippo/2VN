import React,{useEffect,useMemo,useState} from 'react';
import {createPortal} from 'react-dom';
import {RefreshCw,Undo2,Search,UsersRound,Layers,ArrowLeft} from 'lucide-react';
import type {Project} from '@shared/schema';
import type {RecentProject} from '@shared/bookshelf';
import {bySeriesOrder,volumeTitle} from '@shared/shelf-series';
import {spoilerEnabled} from '@shared/spoiler-protection';
import {groupCast,type ActorEntry,type SeriesChange,type SeriesConflict,type SeriesDecision} from '@shared/series-library';
import {desk} from './series-desk-client';
import {SeriesPortraitEditor,type DraftView} from './SeriesPortraitEditor';
import {SeriesBatch} from './SeriesBatch';
import {frameAvatar,SeriesAvatar} from './SeriesAvatar';
import {ArtDialog,PreviewImage} from './ArtCard';
import {useSeriesConfirm} from './SeriesConfirm';

type Review={changes:SeriesChange[];conflicts:SeriesConflict[];confirmed:SeriesDecision[];view?:DraftView};

type Props={
  project:Project; members:RecentProject[];refresh:(changed?:string[])=>Promise<void>;
  tools:HTMLDivElement|null;
  writing:(busy:boolean)=>void; warn:(dirty:boolean)=>void;
};

export function SeriesCastLibrary(props:Props) {
  const [revealed,reveal]=useState(false);
  if(!revealed && (spoilerEnabled(props.project) || props.members.length>1))
    return <section className="series-private">
      <UsersRound size={32} strokeWidth={1.4}/>
      <strong>查看全系列角色</strong>
      <p>可能包含未读作品的角色姓名、造型和剧情。仅此次展示，阅读进度与解锁范围保持不变。</p>
      <button className="btn btn-accent" onClick={()=>reveal(true)}>仅本次查看角色库</button>
    </section>;
  return <Library {...props}/>;
}

function Library({project,members,writing,refresh,warn,tools}:Props){
  const series=project.series!.id;
  const ordered=[...members].sort(bySeriesOrder);
  const titles=new Map(ordered.map(b=>[b.id,volumeTitle(b)]));
  const name=(id:string)=>titles.get(id) ?? '未知作品';
  const [rows,setRows]=useState<ActorEntry[]>([]);
  const [round,reload]=useState(0);
  const [loading,setLoading]=useState('正在汇总…');
  const [missing,setMissing]=useState<string[]>([]);
  const [undo,canUndo]=useState(false);
  const [message,note]=useState('');
  const [error,fail]=useState('');
  const [progress,show]=useState('');
  const [shots,setShots]=useState<string[]>([]);
  const [search,find]=useState('');
  const [main,focus]=useState(false);
  const [selection,select]=useState('');
  const [draft,mark]=useState(false);
  const [batch,setBatch]=useState(false);
  const [review,setReview]=useState<Review>();
  const [resume,setResume]=useState<DraftView>();
  const groups=useMemo(()=>groupCast(rows),[rows]);
  const repeated=useMemo(()=>{
    const seen=new Set<string>(),duplicates=new Set<string>();
    for(const {first} of groups){
      if(seen.has(first.name))duplicates.add(first.name);
      seen.add(first.name);
    }
    return duplicates;
  },[groups]);
  const filtered=groups.filter((g,i)=>(!main || (i<12 && g.count>0)) && g.entries.some(row=>
    [row.name,...row.aliases].some(n=>n.toLowerCase().includes(search.trim().toLowerCase()))));
  const current=groups.find(g=>g.key===selection) ?? filtered[0];
  const memberIds=ordered.map(b=>b.id).join();
  const active=members.filter(b=>b.series?.volume===project.series?.volume);
  const thumb=new Map(project.characters.map(c=>[c.id,c.basePortrait]));
  const busy=!!progress;
  const {ask,confirmation}=useSeriesConfirm();
  function leaveDraft(next:()=>void){
    if(busy)return;
    if(draft)ask('放弃未应用的修改','要放弃未应用的修改吗？','放弃并继续',next);
    else next();
  }
  useEffect(()=>{warn(draft);return ()=>warn(false);},[draft,warn]);
  // Only the editor remounted for this draft save receives the previous scope.
  // Reopening the library must still protect manual and independent portraits.
  useEffect(()=>{if(resume && !loading)setResume(undefined);},[resume,loading]);
  useEffect(()=>{
    let stale=false;
    setRows([]);setMissing([]);canUndo(false);
    void (async()=>{
      const all:ActorEntry[]=[], absent:string[]=[];
      for(const [i,b] of ordered.entries()){
        if(stale)return;
        setLoading('正在统计 '+(i+1)+' / '+ordered.length+' · '+name(b.id));
        try{
          const result=await desk({op:'index',series,book:b.id});
          if(stale)return;
          if(result.undo)canUndo(true);
          all.push(...result.rows??[]);
        }catch(e){absent.push('《'+name(b.id)+'》'+(e as Error).message);}
      }
      if(!stale){setRows(all);setMissing(absent);setLoading('');}
    })();
    return ()=>{stale=true;};
  },[round,series,memberIds]);
  useEffect(()=>window.inkscene.onSeriesProgress(show),[]);
  useEffect(()=>{
    if(!busy)return;
    const lock=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue='';};
    window.addEventListener('beforeunload',lock);
    return ()=>window.removeEventListener('beforeunload',lock);
  },[busy]);

  async function run(label:string,task:()=>Promise<void>){
    if(busy)return;
    show(label);writing(true);fail('');note('');setShots([]);
    try{await task();}
    catch(e){fail((e as Error).message);}
    finally{show('');writing(false);}
  }
  async function commit(changes:SeriesChange[]|null,confirmed:SeriesDecision[]=[],view?:DraftView){
    const result=await desk(changes?{op:'apply',series,changes,confirmed}:{op:'undo',series});
    if(changes && result.conflicts?.length){
      setReview({changes,conflicts:result.conflicts,confirmed,view});
      return;
    }
    const done=result.changed??[];
    fail('');mark(false);setBatch(false);
    setShots(result.shots??[]);
    note(changes?'已保存 '+done.length+' 部作品，原文件已备份。':'已恢复 '+done.length+' 部作品。');
    if(view){select(view.group);setResume(view);}
    setRows([]);setLoading('正在刷新…');
    try{await refresh(done);}finally{reload(n=>n+1);}
  }
  function apply(changes:SeriesChange[],view?:DraftView){return run('正在检查作品…',()=>commit(changes,[],view));}
  const toolbar=<div className="cast-bar">
    <button className="cast-batch" disabled={busy || !groups.length || !!missing.length} onClick={()=>leaveDraft(()=>{
      setBatch(!batch);mark(false);fail('');
    })}>{batch?<><ArrowLeft size={15}/>返回编辑</>:<><Layers size={15}/>批量同步</>}</button>
    {undo && <button aria-label="恢复上次更新" title="恢复上次更新" disabled={busy||!!loading} onClick={()=>leaveDraft(()=>
      ask('恢复上次更新','恢复上次批量修改前的项目文件？若之后修改过任何目标作品，本次恢复会停止。','确认恢复',()=>
        run('正在核对备份…',()=>commit(null)))
    )}><Undo2 size={16}/></button>}
    <button aria-label="刷新角色库" title="刷新角色库" disabled={busy || !!loading} onClick={()=>leaveDraft(()=>{
      mark(false);setBatch(false);reload(n=>n+1);fail('');
    })}><RefreshCw size={15}/></button>
  </div>;
  return <section className="cast-desk">
    {confirmation}
    {review && <ArtDialog title="核对本地角色修改" close={()=>setReview(undefined)}>
      <p>以下角色有尚未同步的修改。确认后采用右侧内容，保留各作品的其他修改和阅读进度。</p>
      <div className="cast-conflicts">
        {review.conflicts.map(local=>{
          const next=review.changes.find(c=>c.targets.some(r=>r.book===local.book && r.actor===local.actor))!;
          return <section key={local.book+local.actor}>
            <strong>《{name(local.book)}》{local.name} · {local.fields.join('、')}有变化</strong>
            <div>{[false,true].map(incoming=>{
              const image=incoming?next.image:local.portrait;
              return <section key={String(incoming)}>
                <strong>{incoming?'将要应用':'本地恢复点'}</strong>
                {local.fields.includes('立绘') && (image
                  ? <PreviewImage image={image} name={local.name} portrait size={380}/> : <p>暂无立绘</p>)}
                {local.fields.includes('提示词') && <p>{(incoming?next.prompt:local.prompt)||'暂无提示词'}</p>}
                {local.fields.includes('别名') && <p>别名 · {(incoming?next.aliases:local.aliases)?.join('、')||'无'}</p>}
                {local.fields.includes('独立造型') && <p>{(incoming?next.mode==='independent':next.mode!=='independent')?'独立造型':'统一造型'}</p>}
              </section>;
            })}</div>
          </section>;
        })}
      </div>
      <div className="art-actions">
        <button className="btn btn-ghost" onClick={()=>setReview(undefined)}>返回编辑</button>
        <button className="btn btn-accent" onClick={()=>{
          const choices=review.conflicts.map(({book,actor,revision})=>({book,actor,revision}));
          setReview(undefined);
          void run('正在重新核对本地记录…',()=>commit(review.changes,[...review.confirmed,...choices],review.view));
        }}>确认采用并更新</button>
      </div>
    </ArtDialog>}
    {tools && createPortal(toolbar,tools)}
    {missing.length>0 && <details className="cast-alert"><summary>{missing.length} 部作品读取失败，批量同步已暂停。请检查文件后刷新。</summary>
      {missing.map(msg=><p key={msg}>{msg}</p>)}</details>}
    {loading ? <p className="series-private">{loading}</p> : !groups.length ?
      <p className="series-private">暂无角色。请先分析并保存作品。</p> :
      batch ? <SeriesBatch {...{series,groups,rows,name,busy,run,commit,mark}}/> :
      <div className="cast-layout">
        <aside className="cast-names">
          <label><Search size={16}/><input type="search" aria-label="搜索角色或别名" placeholder="搜索角色或别名" value={search} disabled={busy}
            onChange={e=>{
              const query=e.currentTarget.value;
              leaveDraft(()=>{select('');find(query);mark(false);});
            }}/></label>
          <div className="cast-tabs" role="group" aria-label="角色筛选">{['全部','主要角色'].map((s,i)=>
            <button key={s} aria-label={s} aria-pressed={main===!!i} disabled={busy} onClick={()=>main!==!!i && leaveDraft(()=>{
              select('');focus(!!i);mark(false);
            })}>{s}{!i && <span>{groups.length}</span>}</button>)}</div>
          <div className="cast-scroll" aria-label="按出场段落数排序">{filtered.map(g=>{
            const local=active.length===1 && g.entries.find(e=>e.book===active[0].id);
            const picture=local && thumb.get(local.actor);
            return <button key={g.key} className="cast-person" aria-pressed={current?.key===g.key} disabled={busy}
              onClick={()=>{if(g!==current)leaveDraft(()=>{select(g.key);mark(false);fail('');});}}
              title={g.first.name+' · '+name(g.first.book)+' · 出场 '+g.count+' 段 · 对白 '+g.speech+' 次 · 提及 '+g.mentions+' 次'}>
              <span className="cast-avatar" aria-hidden="true">{picture ?
                <PreviewImage image={picture} name={g.first.name} size={192} portrait onLoad={frameAvatar}/> :
                <SeriesAvatar series={series} row={g.first}/>}</span>
              <span><strong>{g.first.name}</strong>
                {repeated.has(g.first.name) && <small>{name(g.first.book)}</small>}
                {!g.first.hasImage && <small>待补图</small>}
              </span>
              <span className="cast-count" title="按出场段落数排序，同一段只计一次">{g.count}</span>
            </button>;
          })}{!filtered.length && <p>未找到角色</p>}</div>
        </aside>
        {current && <SeriesPortraitEditor key={current.key+':'+round} {...{series,rows,name,busy,run,apply,mark,fail}}
          group={current} resume={resume} partial={!!missing.length}/>}
      </div>}
    <div className="cast-feedback" aria-busy={busy} role={error?'alert':'status'}>
      {progress || error || message || (batch?'逐项勾选并核对身份，原立绘会进入历史版本。':null)}
      {!!shots.length && <details><summary>{shots.length} 张特写引用旧造型，查看清单</summary>
        {shots.map((s,i)=><p key={i}>{s}</p>)}<p>保留原图，需要时可在作品编辑中重绘。</p></details>}
    </div>
  </section>;
}
