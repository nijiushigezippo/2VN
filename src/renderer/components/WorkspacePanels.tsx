import { spoilerEnabled } from '@shared/spoiler-protection';
import { portraitDemand } from '@shared/portrait-demand';
import { formatPlanScope, formatPreparedRange } from '../reading';
import React, { useEffect, useRef, useState } from 'react';
import { BookOpen, Search, PencilLine, Pause, Play, Image, FileText, Layers } from 'lucide-react';
import type { Project } from '@shared/schema';
import type { RecentProject } from '@shared/bookshelf';
import type { WorkEntry } from '@shared/checkpoint';
import { modeNames } from '@shared/reading-mode';
import { ArtDialog } from './ArtCard';
import type { PreparationUiState } from '../pages/ReadingSetupPage';
import type { AssetPipelineState } from './ReadingStatusPanel';

interface SearchItem {
  name: string;
  detail?: string;
  open: () => void;
  edit?: () => void;
}
export function QuickSearch({recent, actions, openBook, close, chapters, jump}: {
  chapters?: Project['novel']['chapters'];
  jump(index:number):void;
  recent: RecentProject[];
  actions: SearchItem[];
  openBook(id:string, edit:boolean): void;
  close(): void;
}) {
  const [query, setQuery] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  const term = query.trim().toLowerCase();
  const matches = (b:SearchItem) => (b.name+' '+(b.detail ?? '')).toLowerCase().includes(term);
  // A book without an explicit chapter can have its title as the only chapter.
  // Keep the book and commands ahead of jumps, and bound the DOM for long novels.
  const hits = term && chapters ? chapters.filter(c=>c.title.toLowerCase().includes(term)) : [];
  const limit = 50;
  const items:SearchItem[] = [
    ...actions.filter(matches),
    ...hits.slice(0,limit).map(c=>({name:c.title,detail:'当前作品 · 跳转章节',open:()=>jump(c.paragraphStartIdx)})),
    ...recent.map(b => ({name:b.title,detail:[b.chapter, b.filePath.split(/[\\/]/).at(-1)].filter(Boolean).join(' · '),
      open: () => openBook(b.id,false), edit: () => openBook(b.id,true)})).filter(matches)
  ];
  function run(action: () => void) { close(); action(); }
  return <ArtDialog title="快速查找" close={close}>
    <div className="quick-search">
      <label><Search size={18}/><input type="search" aria-label="搜索作品或操作" placeholder={chapters ? '搜索书名、本书章节、最近章节或操作' : '搜索书名、最近章节或操作'}
        value={query} ref={input} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{
          if (e.key==='Escape' && !e.nativeEvent.isComposing) { e.preventDefault(); close(); return; }
          if (e.key==='Enter' && !e.nativeEvent.isComposing && items.length) {
            e.preventDefault();
            if (!e.repeat) run(items[0].open);
          }
        }}/></label>
      {!items.length && <p className="editor-empty">没有匹配的作品或操作</p>}
      {hits.length>limit && <p className="muted">本书匹配 {hits.length} 章，显示前 {limit} 章。可输入更完整的章名。</p>}
      {items.map((b,i) => <div key={i} className="quick-result">
        <button onClick={()=>run(b.open)}><BookOpen size={16}/><span>{b.name}</span><small>{b.detail}</small></button>
        {b.edit && <button aria-label={'编辑'+b.name} onClick={()=>run(b.edit!)}><PencilLine size={16}/></button>}
      </div>)}
    </div>
  </ArtDialog>;
}

export function TaskRecovery({entries,books,disabled,restore,forget,unlinked}:{
  entries:WorkEntry[]; books?:RecentProject[]; disabled:boolean; restore(key:string):void; forget(key:string):void; unlinked?:boolean;
}){
  const [removing,setRemoving]=useState<WorkEntry>();
  const current=removing && entries.find(item=>item.key===removing.key);
  const outdated=current?.updatedAt!==removing?.updatedAt;
  // In a shared list the title alone may refer to several independent copies.
  const names=new Map<string,number>();
  for(const item of entries)names.set(item.name,(names.get(item.name)??0)+1);
  const paths=new Map(books?.map(book=>[book.recoveryKey,book.filePath]));
  function label(item:WorkEntry){
    const path=paths.get(item.key);
    return names.get(item.name)!>1 && path ? item.name+' · '+path.split(/[\\/]/).at(-1) : item.name;
  }
  return <>
    <details className={'task-recovery'+(unlinked?' work-resume':'')}>
      <summary>{unlinked?'未关联的任务恢复点':'任务恢复点'} · {entries.length} 本</summary>
      <p>{disabled?'当前任务结束后可操作。':'载入后暂停生成，确认继续后才会调用模型。请另存为项目以长期保留。'}</p>
      {entries.map(item=><div key={item.key}>
        <button className="btn btn-ghost" disabled={disabled} onClick={()=>restore(item.key)}
          title={paths.get(item.key)} aria-label={'恢复处理任务《'+label(item)+'》'}>
          <strong>{label(item)}</strong><small>{new Date(item.updatedAt).toLocaleString()} · 恢复</small>
        </button>
        <button className="link-button" disabled={disabled} onClick={()=>setRemoving(item)}
          aria-label={'删除任务恢复点《'+label(item)+'》'}>删除</button>
      </div>)}
    </details>
    {removing && <ArtDialog title="删除任务恢复点" close={()=>setRemoving(undefined)}>
      <div className="task-forget">
        <p>删除《{label(removing)}》在 {new Date(removing.updatedAt).toLocaleString()} 的本地恢复点？未另存的内容可能丢失。已保存的项目文件不受影响。</p>
        {outdated && <p role="alert">恢复点已更改，请重新选择。</p>}
        <div className="art-actions">
          <button className="btn btn-ghost" onClick={()=>setRemoving(undefined)}>取消</button>
          <button className="btn btn-danger" disabled={disabled || outdated}
            onClick={()=>{setRemoving(undefined);forget(removing.key);}}>确认删除</button>
        </div>
      </div>
    </ArtDialog>}
  </>;
}

export function TaskDrawer({book, taskStatus, approved, paused, prep, assets, queued, busy, close, manage, pause, stop, retry, retryArt, message, children}: {
  taskStatus: string; book: Project | null; approved: boolean; paused: boolean; prep: PreparationUiState; assets: AssetPipelineState;
  queued:Set<string>; busy: boolean; close():void; manage():void; pause(value:boolean):void; stop():void; retry():void; retryArt():void;
  message?:string;
  children?:React.ReactNode;
}) {
  const progress = book?.storyState?.bookPreparation;
  const analyzed = progress?.verified?.reduce((sum,row)=>sum+row.end-row.start,0) ??
    (book ? book.readingPlan.endIdx-book.readingPlan.startIdx : 0);
  const demand = book && portraitDemand(book);
  const speakers = book?.characters.filter(c=>demand?.get(c.id)?.pages.length) ?? [];
  const rows = book ? [
    {label:'正文分析', icon:FileText, count:analyzed,total:book.novel.paragraphs.length,unit:'段'},
    {label:'角色立绘', icon:Layers, count:speakers.filter(c=>c.basePortrait).length,total:speakers.length,unit:'张'},
    ...['background','illustration'].map(type=>{
      const scenes=book.scenes.filter(s=>s.type===type);
      return {label:type==='background'?'场景背景':'特写与插画',icon:Image,count:scenes.filter(s=>s.image).length,total:scenes.length,unit:'张'};
    })
  ] : [];
  const protectedBook=book && spoilerEnabled(book);
  const waiting = book ? [
    ...book.characters.filter(c => queued.has(c.id)).map(c => c.name),
    ...book.scenes.filter(s => queued.has(s.id)).map(s => s.location || s.summary || s.id)
  ] : [];
  return <ArtDialog title="后台任务" close={close}>
    <div className="task-drawer">
      {!book ? <p>暂无任务，打开作品后可查看处理进度。</p> : <>
        <h2>{book.name}</h2>
        <p>{modeNames[book.readingMode ?? 'instant']}　·　{taskStatus}</p>
        {book.readingMode === 'continuous' && <p>{book.continuousArt === 'all' ? '全书作画 · 当前画面优先' : '随阅读进度作画'}
          {waiting.length > 0 && ' · 队列 ' + waiting.length + ' 项'}</p>}
        {rows.map(row => <div className="task-line" key={row.label}>
          <div><row.icon size={16}/>{row.label}<span>{row.count} / {row.total} {row.unit}</span></div>
          <progress aria-label={row.label} max={row.total || 1} value={row.count}/>
        </div>)}
        <p>图片按已识别素材统计，含待审核图片。</p>
        <details><summary>任务明细 · 本次已采用 {assets.succeeded} 张</summary>
          <p>{formatPreparedRange(book.readingPlan, book.novel.paragraphs.length)} · {formatPlanScope(book.readingPlan,book.novel.paragraphs.length)}</p>
          {waiting.length > 0 && <p>画面队列 · {waiting.length} 项</p>}
          {!protectedBook && waiting.map((name,i)=><p key={i}>{name}</p>)}
        </details>
        {prep.running && <p role="status">{message}</p>}
        {assets.running && <p role="status">{assets.currentLabel}　{assets.phase}</p>}
        {prep.error && <p role="alert">{protectedBook ? '正文分析未完成，可重试准备。' : prep.error}</p>}
        {assets.failures.map(f=><p key={f.key} role="alert">{f.label} · {f.error}</p>)}
        <div className="art-actions">
          {approved && <button className="btn" disabled={busy} onClick={()=>pause(!paused)}>
            {paused ? <Play size={15}/> : <Pause size={15}/>}{paused?'继续自动生成':'暂停自动生成'}</button>}
          {prep.running && (!approved || !prep.automatic) && <button className="btn" disabled={busy} onClick={stop}>停止分析</button>}
          {prep.error && !prep.running && <button className="btn" disabled={busy} onClick={retry}>重试准备</button>}
          {!!assets.failures.length && approved && <button className="btn" disabled={busy || paused} onClick={retryArt}>重试失败项</button>}
          <button className="btn btn-accent" disabled={busy} onClick={()=>{close();manage();}}>查看作品</button>
        </div>
      </>}
      {children}
    </div>
  </ArtDialog>;
}

