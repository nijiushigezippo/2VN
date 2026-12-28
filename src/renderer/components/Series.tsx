import React, { useState } from 'react';
import { X } from 'lucide-react';
import type { Character, Project, Series } from '@shared/schema';
import type { RecentProject } from '@shared/bookshelf';
import { availableSeriesCast, seriesMatches, useSeriesLook } from '@shared/series';
import { getAssetDisplayDataUrl } from '@shared/portrait-cutout';
import { ArtDialog } from './ArtCard';
import { SeriesCastLibrary } from './SeriesCastLibrary';
import { useSeriesConfirm } from './SeriesConfirm';
import {SeriesOrder} from './SeriesOrder';
import {bySeriesOrder} from '@shared/shelf-series';
import { detachSeries } from './series-manager-model';
import './series.css';
import './series-manager.css';

export function seriesGroups(books:RecentProject[]) {
  const groups=new Map<string,RecentProject[]>();
  for (const b of books) if (b.series) {
    if (!groups.has(b.series.id)) groups.set(b.series.id,[]);
    groups.get(b.series.id)!.push(b);
  }
  return [...groups.values()].map(list=>list.sort((a,b)=>a.series!.volume-b.series!.volume));
}
export function SeriesShelf({books,project,busy,open,add,change}:{books:RecentProject[];project:Project|null;
  busy:boolean;open(id:string):void;add(id:string):void;change(series?:Series):void}) {
  const [name,setName]=useState(project?.series?.title ?? '');
  const {ask,confirmation}=useSeriesConfirm();

  const groups=seriesGroups(books);
  if (!project && !groups.length) return null;
  const s=project?.series;

  return <section className="series-shelf" aria-label="系列书架">
    {confirmation}
    <div className="series-header"><strong>系列作品</strong>
    {project && <details className="series-manage"><summary>{s?'管理当前作品':'用当前作品创建系列'}</summary>
      <p>《{project.name}》 · 修改后请保存作品。</p>
      <div className="series-line">
        <input aria-label="系列名称" placeholder="系列名称" maxLength={80} value={name} disabled={!!s} onChange={e=>setName(e.target.value)}/>
        {!s && <button className="btn btn-accent" disabled={busy || !name.trim()}
          onClick={()=>change({id:crypto.randomUUID(),title:name.trim(),volume:1,cast:[]})}>应用</button>}
        {s && <button className="btn" disabled={busy} onClick={()=>ask('移出系列','移出系列并清除前卷候选库？已采用的立绘和个人形象会保留，续集继承授权会关闭。','确认移出',()=>change())}>移出系列</button>}
      </div>


    </details>}</div>
    {groups.map(list=>{
      const last=list[list.length-1];
      return <details key={last.series!.id}><summary>{last.series!.title}　·　{list.length} 卷</summary>
        <div className="series-line">{[...list].sort(bySeriesOrder).map((b,i)=><button key={b.id} className="btn" disabled={busy} onClick={()=>open(b.id)}>
          第 {i+1} 部　{b.title} · {b.progress}%</button>)}
        <button className="btn btn-accent" disabled={busy} onClick={()=>add(last.id)}>＋ 添加续集</button></div>
      </details>;
    })}
  </section>;
}

export type EditActor=(update:(book:Project)=>Project)=>boolean;
function SeriesImage({member}:{member:Series['cast'][number]}) {
  const image=member.base;
  return image ? <img alt={member.name} width="85" src={getAssetDisplayDataUrl(image)}/> : null;
}
export function SeriesLooks({book,actor,edit,disabled}:{book:Project;actor:Character;edit:EditActor;disabled:boolean}) {
  const [picked,setPicked]=useState('');
  const cast=availableSeriesCast(book);
  if (!cast.length) return null;
  const matches=seriesMatches(book,actor);
  const member=cast.find(m=>m.key===picked) ?? cast.find(m=>m.key===actor.seriesIdentity) ?? matches[0]?.member;
  function apply(use:boolean) {
    edit(current=>{
      const row=current.characters.find(c=>c.id===actor.id);
      if (!row || row!==actor) throw Error('角色已有更新，请重新打开。');
      const replacement=use && member ? useSeriesLook(current,actor,member,true) :
        {...actor,independentLook:true,seriesIdentity:undefined};
      return {...current,characters:current.characters.map(c=>c===actor?replacement:c)};
    });
  }
  return <details className="reading-edit-details"><summary>前卷造型 · {actor.independentLook?'独立造型':actor.seriesIdentity?'已关联':matches.length?'待确认':'手动关联'}</summary>
    <select aria-label="选择前卷角色"  value={member?.key ?? ''} onChange={e=>setPicked(e.target.value)}>
      <option value="" disabled>选择前卷角色</option>
      {cast.map(m=><option key={m.key} value={m.key}>{m.name} · 来源 {m.volume}</option>)}
    </select>
    {member && <><div className="series-line"><SeriesImage member={member}/>
      <p>{member.prompt || '已确认的前卷立绘'}</p></div>
      {member.role?.carry && !actor.readingRole && <small>将同时继承前卷已授权的个人形象和显示名。</small>}
      {(actor.visualDesign.status!=='approved' || book.visualStyle.status!=='approved' || actor.visualDesign.pendingPortraitReview) &&
        <p>请先确认当前作品风格和角色设计。</p>}
      <small>请核实身份、年龄和服装。当前作品已有立绘将保留在历史记录中。</small>
      <div className="series-line"><button className="btn" disabled={disabled || actor.visualDesign.status!=='approved' || book.visualStyle.status!=='approved' || !!actor.visualDesign.pendingPortraitReview} onClick={()=>apply(true)}>采用前卷造型</button>
        <button className="btn" disabled={disabled} onClick={()=>apply(false)}>保持独立造型</button></div></>}
  </details>;
}

type SeriesManagerProps = {
  project:Project; books:RecentProject[]; filePath?:string|null; dirty?:boolean;
  initial:'manage'|'cast'; busy:boolean; edit:EditActor;
  refresh:(changed?:string[])=>Promise<void>; save:()=>Promise<boolean>; close:()=>void; add:(id:string)=>void;
};

const pathKey = (value?:string|null) => value?.replaceAll('/', '\\').toLowerCase();

function VolumeEditor({books, filePath, locked, change}:{
  books:RecentProject[]; filePath?:string|null; locked:boolean;
  change:(series?:Series, source?:RecentProject)=>void;
}) {

  const [title,setTitle] = useState('');
  const [existing,setExisting] = useState(false);
  const [selection,setSelection] = useState('');
  const groups = seriesGroups(books.filter(row => pathKey(row.filePath)!==pathKey(filePath)));
  const sources = groups.map(list=>list[list.length-1]);
  const source = sources.find(b=>b.id===selection) ?? (!selection ? sources[0] : undefined);
  const previous = source?.series;
  const duplicate = previous && groups.find(list=>list[0].series!.id===previous.id)!
    .filter(row=>row.series!.volume===previous.volume).length>1;
  const joinProblem = !source ? '请重新选择系列。' : duplicate ? '请先将重复的最新作品移出系列。' :
    previous!.volume>=9999 ? '系列作品已达上限。' : '';
  return <section className="series-form">
    <div className="series-pills">
      <button disabled={locked} aria-pressed={!existing} onClick={()=>setExisting(false)}>新建系列</button>
      {!!sources.length && <button disabled={locked} aria-pressed={existing} onClick={()=>setExisting(true)}>加入已有系列</button>}
    </div>
    {existing ? <>
      <label>已有系列<select aria-label="已有系列" disabled={locked} value={source?.id ?? ''}
        onChange={e=>setSelection(e.target.value)}>
        {!source && <option value="" disabled>选择系列</option>}
        {sources.map(row=><option key={row.id} value={row.id}>
          {row.series!.title} · 继承自《{row.title}》
        </option>)}
      </select></label>
      {joinProblem ? <p role="alert">{joinProblem}</p> :
        <p>将添加到系列末尾，沿用前卷已确认的角色资料和获准继承的个人形象。当前作品已有立绘不会被自动替换。</p>}
      <button className="btn btn-accent" disabled={locked || !!joinProblem} onClick={()=>change(undefined,source)}>加入系列</button>
    </> : <>
      <div className="series-fields">
        <label>系列名称<input aria-label="系列名称" value={title} maxLength={80} placeholder="例如，十宗罪" disabled={locked}
          onChange={e=>setTitle(e.target.value)}/></label>
      </div>
      <p>保存后，可在其他作品的「系列管理」中加入此系列，也可以直接添加续集。</p>
      <button className="btn btn-accent" disabled={!title.trim() || locked}
        onClick={()=>change({id:crypto.randomUUID(),title:title.trim(),volume:1,cast:[]})}>创建系列</button>
    </>}
  </section>;
}

export function SeriesManager({project, books, filePath, dirty, initial, busy, edit, save, close, add, refresh}:SeriesManagerProps) {
  const [page,setPage] = useState(project.series ? initial : 'manage');
  const [pending,setPending] = useState('');
  const [error,setError] = useState('');
  const [message,setMessage] = useState('');
  const [changed,setChanged] = useState(false);
  const [ordering,guard]=useState(false);
  const [draft,warn]=useState(false);
  const [writing,setWriting]=useState(false);
  const [tools,setTools]=useState<HTMLDivElement|null>(null);
  const locked = busy || !!pending || writing;
  const members=books.filter(b=>b.series && b.series.id===project.series?.id);
  const active=members.find(b=>pathKey(b.filePath)===pathKey(filePath));
  const latest=[...members].sort((a,b)=>b.series!.volume-a.series!.volume);
  const saved=!!active && !changed && !dirty;
  const {ask,confirmation}=useSeriesConfirm();
  function leavePage(next:()=>void){
    if(locked)return;
    if(ordering||draft)ask('放弃未应用的修改','尚有未应用的修改，放弃这些修改吗？','放弃并继续',next);
    else next();
  }
  async function order(ids:string[]){
    setPending('正在保存顺序…');setError('');
    try{
      const result=await window.inkscene.seriesDesk({op:'order',series:project.series!.id,ids});
      if(!result.ok)throw Error(result.error);
      await refresh();
      setMessage('已更新作品库阅读顺序。');
    }catch(e){setError((e as Error).message);}
    finally{setPending('');}
  }
  const series = project.series;
  function update(next:Project, note:string) {
    if (!edit(before=>{
      if (before!==project) throw Error('作品已更新，请重新核对。');
      return next;
    })) throw Error('作品已更新，未应用此次修改。请重新核对。');
    setChanged(true);
    setError('');
    setMessage(note);
  }
  async function change(next?:Series, source?:RecentProject) {
    if (locked) return;
    setError('');
    try {
      if (source) {
        if (!source.series || pathKey(source.filePath)===pathKey(filePath)) throw Error('不能将当前作品作为前卷。');
        setPending('正在读取前卷造型…');
        const result=await window.inkscene.seriesSource(source.id);
        if (!result.ok) throw Error(result.error);
        if (result.data.id!==source.series.id || result.data.volume!==source.series.volume+1)
          throw Error('前卷信息已更改，请重新选择。');
        next=result.data;
      }
      update(next ? {...project,series:next} : detachSeries(project),
        !next?'已移出系列。':source?'已加入系列，可前往角色库比较造型。':'已创建系列。');
    } catch(e) { setError(e instanceof Error?e.message:'无法更新系列。'); }
    finally { setPending(''); }
  }
  async function persist() {
    if (locked) return;
    setPending('正在保存…');setError('');
    try {
      if (!await save()) throw Error('保存未完成，修改仍保留在工作台中。请重试或另存为。');
      setMessage('');setChanged(false);
    } catch(e) { setError(e instanceof Error?e.message:'保存失败，请稍后重试。'); }
    finally { setPending(''); }
  }
  const dismiss=()=>leavePage(()=>{
    if(changed)ask('关闭系列管理','当前作品还有未保存的系列修改。关闭后仍会保留在工作台中，确定关闭？','确认关闭',close);
    else close();
  });
  return <ArtDialog title="系列管理" locked={locked} close={dismiss} customHeader={!!series}>
    <div className="series-manager" aria-busy={locked} data-panel={series?page:undefined}>
      {confirmation}
      {series ? <div className="series-head">
        <div className="series-current" title={series.title+' · '+project.name}>
          <strong>{series.title}</strong>
          <small>{members.length+(active?0:1)} 部作品</small>
        </div>
        <div className="series-pills" role="group" aria-label="系列视图">
          <button aria-pressed={page==='manage'} disabled={locked} onClick={()=>page!=='manage' && leavePage(()=>setPage('manage'))}>作品管理</button>
          <button aria-pressed={page==='cast'} disabled={locked} onClick={()=>page!=='cast' && leavePage(()=>setPage('cast'))}>系列角色库</button>
        </div>
        <div className="series-head-actions">
          <div ref={setTools}/>
          <button className="series-close" aria-label="关闭" title="关闭" disabled={locked} onClick={dismiss}><X size={18}/></button>
        </div>
      </div> : <div className="series-current"><strong>{project.name}</strong></div>}
      {series && saved && active ? page==='cast' ?
        <SeriesCastLibrary project={project} members={members} refresh={refresh} writing={setWriting} warn={warn} tools={tools}/> :
        <SeriesOrder active={active.id} rows={members} disabled={locked} guard={guard} store={order}
          add={()=>{
            if(latest[0].series!.volume===latest[1]?.series!.volume){
              setError('来源作品存在重复副本，请先将多余副本移出系列。');return;
            }
            if(latest[0].series!.volume>=9999){setError('系列作品已达上限。');return;}
            close();add(latest[0].id);
          }} remove={()=>{
            ask('移出系列','将《'+project.name+'》移出系列？已采用的立绘和阅读进度会保留，续集继承授权将关闭。','确认移出',()=>change());
          }}/> :
        series ? <section className="series-private">先保存当前作品，即可调整顺序、查看全系列角色并同步造型。</section> :
        <VolumeEditor books={books} filePath={filePath} locked={locked} change={change}/>}
      {(!series || !saved || error || pending || (message && page==='manage')) && <footer className="series-row">
        {error ? <span role="alert">{error}</span> :
          <span role="status">{pending || ((message || '')+(changed || dirty?'请保存作品的修改。':message?'':'仅修改当前作品。'))}</span>}
        {!saved && <button className="btn btn-accent" disabled={locked || !(changed || dirty || !active && series)} onClick={persist}>保存作品</button>}
      </footer>}
    </div>
  </ArtDialog>;
}
