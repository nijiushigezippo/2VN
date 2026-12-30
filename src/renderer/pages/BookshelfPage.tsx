import { ArtDialog } from '../components/ArtCard';
import { modeNames } from '@shared/reading-mode';
import { isProjectPath } from '@shared/project-files';
import { projectInstance } from '@shared/reading-progress';
import { ShelfScenery, useShelfPreview, demoCover, readShelfPins, type Preview } from '../components/ShelfScenery';
import { FramePicker, ShelfHeader, ShelfNavigation, type Appearance } from '../components/ShelfControls';
import type { Project } from '@shared/schema';
import React, { useState, useRef, useEffect, useLayoutEffect } from 'react';
import { Landscape, usePoster } from '../components/WidePoster';
import { Heart, Play, ChevronLeft, ChevronRight, PencilLine, BookOpen, ListTree, Ellipsis, Trash2, Library, UsersRound } from 'lucide-react';
import type { BookSummary, RecentProject } from '@shared/bookshelf';
import { seriesShelf, volumeTitle, orderedLibrary } from '@shared/shelf-series';

interface ShelfBook extends BookSummary {
  id: string;
  lastReadAt?: string;
  position?: RecentProject['position'];
  demo?: boolean;
  cover?:string;
  chapters?():void;
  unsaved?: boolean;
  filePath?: string | null;
  recoveryKey?: string;
  filename?: string;
  task?: string;
  more?(): void;
  onOpen: () => void;
  onEdit?: () => void;
}

const startLabel=(b:ShelfBook)=>b.demo?'开始体验':'进入故事';
const readLabel=(b:ShelfBook)=>b.demo?'开始体验《雨巷初遇》':'进入故事《'+b.title+'》';

function BookCard({book,busy,liked,toggle,current,enter,leave,select,detailChanged,count,browse,inSeries}:{
  book:ShelfBook; busy:boolean; liked:boolean; toggle():void; current:boolean;
  count?:number; browse():void; inSeries:boolean;
  enter():void; leave():void; select():void; detailChanged(value:boolean):void;
}) {
  const {ref,url}=usePoster(book.id,book.cover);
  const detail=React.useRef<HTMLDialogElement>(null);
  const button=React.useRef<HTMLButtonElement>(null);
  const start=startLabel(book);
  const label=count ? book.series!.title : inSeries ? volumeTitle(book) : book.title;
  const caption=count ? volumeTitle(book) : book.filename || (book.demo?'内置演示作品':book.chapter||'尚未开始');
  const hovering=useRef(false);
  const launch=(action:()=>void)=>{detail.current?.close();action()};
  const openDetail=()=>{
    const dialog=detail.current!, rect=button.current!.getBoundingClientRect();
    select();
    dialog.showModal();
    detailChanged(true);
    if(!matchMedia('(prefers-reduced-motion: reduce)').matches){
      dialog.animate([{clipPath:'inset('+rect.top+'px '+(innerWidth-rect.right)+'px '+(innerHeight-rect.bottom)+'px '+rect.left+'px round 20px)'},
        {clipPath:'inset(0px 0px 0px 0px round 0px)'}],{duration:460,easing:'cubic-bezier(.22,.72,.2,1)'});
    }
  };
  return <article className={'shelf-entry'+(current?' is-preview':'')+(count?' is-collection':'')} ref={ref}
    onPointerMove={e=>{
      // A new card can appear beneath a stationary pointer when opening a series.
      if(e.pointerType!=='touch' && !hovering.current) { hovering.current=true; enter(); }
    }} onPointerLeave={()=>{hovering.current=false;leave()}}
    onFocus={e=>{if(e.target.matches(':focus-visible'))select()}}>
    <div className="volume-cover">
      <button className="wide-card" type="button" ref={button} disabled={busy} onClick={book.demo ? openDetail : book.onOpen} aria-label={'查看《'+book.title+'》'}>
        <Landscape title={book.title} url={url}/>
        <span className="wide-name" title={book.filename ? book.filePath ?? book.title : book.title}>{label}</span>
      </button>
      {count && <button type="button" className="collection-open" disabled={busy} onClick={browse}
        aria-label={'展开《'+label+'》共 '+count+' 部'}>{count} 部<ChevronRight size={13}/></button>}
      {inSeries && <span className="volume-number">第 {book.seriesRank ?? book.series!.volume} 部</span>}
    </div>
    {!book.demo&&<button type="button" className="poster-fav" aria-label={'收藏《'+book.title+'》'} aria-pressed={liked} onClick={toggle}><Heart size={16} fill={liked?'currentColor':'none'}/></button>}
    <div className="shelf-title">
      {book.onEdit&&<button className="edit-book" title="编辑项目" onClick={book.onEdit} disabled={busy} aria-label={'编辑项目《'+book.title+'》'}><PencilLine size={14}/></button>}
      {book.more&&<button className="edit-book" title="管理作品" onClick={book.more} disabled={busy} aria-label={'管理《'+book.title+'》'}><Ellipsis size={17}/></button>}
    </div>
    <div className="shelf-meta">
      <div className="cinema-progress">
        {book.chapters ? <button className="grid-chapters" disabled={busy} onClick={book.chapters}
          title="章节目录" aria-label={'章节目录《'+book.title+'》'}><ListTree size={15}/><span>{caption}</span></button> :
          <span><BookOpen size={14}/>{caption}</span>}
        <span><progress value={book.progress} max={100}/>{book.progress}%</span>
      </div>
      <button type="button" className="wide-play" aria-label={readLabel(book)} disabled={busy} onClick={book.onOpen}><Play size={12} fill="currentColor"/>{start}</button>
    </div>
    {(book.task||book.unsaved)&&<div className="shelf-task">{[book.unsaved?'待保存':'',book.task].filter(Boolean).join(' · ')}</div>}
    <dialog onClose={()=>detailChanged(false)} className={'story-detail'+(busy?' busy':'')} ref={detail} aria-label={book.title}>
      <Landscape title={book.title} url={url}/>
      <button className="detail-back" onClick={()=>detail.current?.close()}><ChevronLeft size={18}/>作品库</button>
      <section>
        <h2>{book.title}</h2>
        <p>{book.chapter || '从第一章开始'}　{book.readingMode && modeNames[book.readingMode]}　{book.progress ? '已读 '+book.progress+'%' : ''}</p>
        <div><button className="story-go" disabled={busy} onClick={()=>launch(book.onOpen)}><Play fill="currentColor" size={16}/>{start}</button>
        {book.chapters&&<button disabled={busy} onClick={()=>launch(book.chapters!)}>章节目录</button>}
        {book.onEdit&&<button disabled={busy} onClick={()=>launch(book.onEdit!)}><PencilLine size={15}/>编辑作品</button>}</div>
      </section>
    </dialog>
  </article>;
}

function DeleteBookDialog({book,dirty,disabled,close,confirm}:{
  book:ShelfBook; dirty:boolean; disabled:boolean; close():void; confirm(trashKey?:string):Promise<void>;
}) {
  const [trash,setTrash]=useState(false);
  const [pending,setPending]=useState(false);
  const canTrash=book.recoveryKey && book.filePath && isProjectPath(book.filePath);
  return <ArtDialog title="删除作品" locked={pending} close={()=>{if(!pending)close()}}>
    <div className="cinema-removal">
      <div className="removal-book">
        <BookOpen size={21} aria-hidden="true"/>
        <strong>{book.title}</strong>
        <small>{book.filePath || '尚未保存为项目文件'}</small>
      </div>
      {book.filePath && <p>{trash
        ? '将从书库移除这部作品，并把上面的项目文件移至系统回收站。原始 TXT 和任务恢复点会保留。'
        : '仅从书库移除这部作品。项目文件会保留，之后可以通过「打开项目」重新加入。'}</p>}
      {(dirty || !book.filePath) && <p className="removal-warning">此作品将关闭，未保存的更改会丢失。</p>}
      {canTrash && <label><input type="checkbox" disabled={pending} checked={trash}
        onChange={e=>setTrash(e.target.checked)}/>同时将项目文件移至系统回收站</label>}
      <footer>
        <button className="btn btn-ghost" disabled={pending} onClick={close}>取消</button>
        <button className="btn btn-danger" disabled={disabled || pending} onClick={async ()=>{
          setPending(true);
          try {await confirm(trash ? book.recoveryKey : undefined)} finally {setPending(false)}
        }}><Trash2 size={16}/>{pending?'正在处理…':!book.filePath?'放弃并关闭':trash?'移至回收站':'从书库移除'}</button>
      </footer>
    </div>
  </ArtDialog>;
}

export function BookshelfPage({ appearance, onPreview, project, loaded=true, suspended, toolbar, fileActions, seriesPanel, manageSeries, recent, shelfActions, active, activeDirty, activeRunning, busy, canOpenFile, canRecover, onImport, onOpenFile, onContinueActive,
  onContinueRecent, onEditActive, onEditRecent, onRecover, onDemo, favorites, toggleFavorite }: {
  favorites:string[];
  toggleFavorite(key:string):void;
  project?: Project | null;
  appearance: Appearance;
  onPreview(frame:Preview):void;
  loaded?: boolean;
  suspended?: boolean;
  toolbar?: React.ReactNode;
  fileActions?: React.ReactNode;
  seriesPanel?: React.ReactNode;
  manageSeries?(id:string,view:'manage'|'cast'):void;
  recent: RecentProject[];
  shelfActions?: {
    task?: string;
    remove(id: string, trashKey?: string): Promise<boolean>;
    chapters(id: string): void;
  };
  active: (BookSummary & { filePath: string | null; cover?:string }) | null;
  activeDirty: boolean;
  activeRunning: boolean;
  busy: boolean;
  canOpenFile: boolean;
  canRecover: boolean;
  onImport: () => void;
  onOpenFile: () => void;
  onContinueActive: () => void;
  onContinueRecent: (id: string) => void;
  onEditActive: () => void;
  onEditRecent: (id: string) => void;
  onRecover: () => void;
  onDemo: () => void;
}) {
  const activePath = active?.filePath?.toLowerCase();
  const books: ShelfBook[] = recent.filter(item => item.filePath.toLowerCase() !== activePath)
    .map(item => ({ ...item, onOpen: () => onContinueRecent(item.id), onEdit: () => onEditRecent(item.id) }));
  if (active) books.unshift({ ...active, id: 'active', unsaved: !active.filePath, onOpen: onContinueActive, onEdit: onEditActive });
  const demo: ShelfBook = { id: 'demo', title: '雨巷初遇', chapter: '第一章　初遇', cover:demoCover, progress: 0, demo: true, onOpen: onDemo };
  const [selected, setSelected] = useState<string | null>(null);
  const activeEntry = activePath ? recent.find(item => item.filePath.toLowerCase() === activePath) : null;
  if (active) {
    books[0].recoveryKey = activeEntry?.recoveryKey;
    books[0].lastReadAt = activeEntry?.lastReadAt || activeEntry?.position?.timestamp || undefined;
    if(active.series?.id===activeEntry?.series?.id)books[0].seriesRank=activeEntry?.seriesRank;
    books[0].position = project?.readingProgress;
    books[0].task = shelfActions?.task;
  }
  orderedLibrary(books).forEach((row,i)=>books[i].seriesRank=row.seriesRank);
  for (const book of books) {
    if(shelfActions){
      book.chapters=()=>shelfActions.chapters(book.id);
      book.more=()=>setSelected(book.id);
    }
    if (book.filePath && books.some(other => other.id !== book.id && other.title === book.title)) {
      book.filename = book.filePath.split(/[\\/]/).at(-1);
    }
  }
  const target = books.find(book => book.id === selected);
  const action = (run: () => void) => () => { setSelected(null); run(); };
  const [filter,setFilter] = useState(0);
  const entries = !books.length && loaded ? [demo] : books;
  const keyOf=(book:ShelfBook)=>book.recoveryKey || book.filePath || (book.unsaved && project ? projectInstance(project) : book.title);
  const toggle=(book:ShelfBook)=>toggleFavorite(keyOf(book));
  const filtered = entries.filter(b => filter===3 ? favorites.includes(keyOf(b)) : !filter || (filter === 1 ? b.progress < 100 && (b.progress > 0 || b.started) : b.progress === 100));


  const {look,change}=appearance;
  const stage=!look.grid;
  const [removing,setRemoving]=useState<ShelfBook|null>(null);
  const [dialog,setDialog]=useState<'settings'|'choice'|'detail'|null>(null);
  const [focusId,setFocusId]=useState('');
  const rail=useRef<HTMLDivElement>(null);
  const [expanded,setExpanded]=useState<{id:string;anchor:string;left:number;top:number;stage:boolean}>();
  // Reading-state and favorite filters always refer to individual books.
  const grouped=look.groupSeries!==false && !filter;
  const {items:matching,badges,scope}=seriesShelf(filtered,grouped,expanded?.id,focusId);
  const pending=useRef<number>();
  const focus=matching.find(b=>b.id===focusId) ?? matching[0];
  const heroTitle=focus ? (scope || badges.has(focus.id) ? volumeTitle(focus) : focus.title) : '';
  const index=matching.indexOf(focus);
  const blocked=busy||suspended||!!target||!!dialog||!!removing;
  const cancel=()=>window.clearTimeout(pending.current);
  const select=(id:string)=>{cancel();setFocusId(id)};
  const backButton=useRef<HTMLButtonElement>(null);
  const browse=(book:ShelfBook)=>{
    if(!book.series || !badges.has(book.id))return;
    select(book.id);
    setExpanded({id:book.series.id,anchor:book.id,stage,left:rail.current?.scrollLeft??0,top:rail.current?.closest('main')?.scrollTop??0});
  };
  const leaveSeries=()=>{
    if(!expanded)return;
    select(expanded.anchor);
    setExpanded(undefined);
  };
  const hover=(id:string)=>{
    cancel();
    if(!blocked && focus?.id!==id) pending.current=window.setTimeout(()=>setFocusId(id),250);
  };
  const step=(n:number, keyboard=false)=>{
    if(matching.length<2)return;
    const selected=keyboard ? document.activeElement?.closest('.shelf-entry') : null;
    const focused=selected && rail.current ? Array.from(rail.current.children).indexOf(selected) : -1;
    const next=((focused>=0 ? focused : index)+n+matching.length)%matching.length;
    select(matching[next].id);
    const item=rail.current?.children[next];
    if(!item)return;
    if(keyboard)item.querySelector<HTMLButtonElement>('.wide-card')?.focus({preventScroll:true});
    item.scrollIntoView({block:'nearest',inline:'nearest',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
  };
  useEffect(()=>cancel,[filter,stage,blocked,recent,scope?.id,grouped]);
  const previousScope=useRef<typeof expanded>();
  useLayoutEffect(()=>{
    const from=previousScope.current;
    previousScope.current=scope ? expanded : undefined;
    if(expanded && !scope)setExpanded(undefined);
    const strip=rail.current;
    if(!strip)return;
    const main=strip.closest('main');
    const selected=strip.querySelector<HTMLElement>('.is-preview');
    if(scope) (selected?.querySelector<HTMLButtonElement>('.wide-card') ?? backButton.current)?.focus({preventScroll:true});
    if(from && !scope && !blocked) {
      (selected?.querySelector<HTMLButtonElement>('.collection-open') ?? selected?.querySelector<HTMLButtonElement>('.wide-card'))?.focus({preventScroll:true});
    }
    if(from && !scope && from.stage===stage && grouped){
      strip.scrollLeft=from.left;
      if(main)main.scrollTop=from.top;
    } else if(selected && !filter) {
      selected.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
    }
  },[scope?.id,grouped]);
  useEffect(()=>{
    if(!stage || !rail.current)return;
    const current=rail.current.querySelector<HTMLElement>('.is-preview');
    if(current)rail.current.scrollLeft=current.offsetLeft-9;
    rail.current.closest('main')?.scrollTo({top:0});
  },[stage]);
  useEffect(()=>{
    const move=(e:KeyboardEvent)=>{
      if(blocked || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey ||
         (e.target as HTMLElement)?.closest?.('input,select,textarea,[contenteditable]') || document.querySelector('dialog[open]')) return;
      if(e.key==='Escape' && scope){
        e.preventDefault();
        leaveSeries();
      }else if(e.key==='ArrowLeft'||e.key==='ArrowRight'){
        const target=e.target;
        if(target instanceof Element && target.closest('button,a,summary') && !target.matches('.wide-card'))return;
        e.preventDefault();
        step(e.key==='ArrowLeft'?-1:1,true);
      }
    };
    window.addEventListener('keydown',move);
    return ()=>window.removeEventListener('keydown',move);
  });
  const [pins,setPins]=useState(readShelfPins);
  const pinKey=focus?.recoveryKey || (focus?.id==='active' ? activeEntry?.id || project?.instanceId || project?.id : focus?.id) || '';
  const pin=typeof pins[pinKey]==='string' ? pins[pinKey] : '';
  const currentBook=focus?.id==='active' ? project??null : null;
  const preview=useShelfPreview(focus?.id,currentBook,pin,recent);
  useEffect(()=>{if(preview)onPreview(preview)},[preview,onPreview]);
  const pick=(value:string)=>{
    const next={...pins,[pinKey]:value};
    if(!value)delete next[pinKey];
    setPins(next);
    try{localStorage.setItem('inkscene-shelf-pins',JSON.stringify(next))}catch{/* session only */}
    setDialog(null);
  };
  const liked=focus && favorites.includes(keyOf(focus));
  const mode=(grid:boolean)=>change({grid});
  const changeAppearance:Appearance['change']=patch=>{
    if(patch.groupSeries!==undefined && patch.groupSeries!==look.groupSeries && focus)select(focus.id);
    change(patch);
  };
  const removalBlock=(book?:ShelfBook)=>!book ? '没有选中的作品' : book.demo ? '内置演示作品无法删除'
    : book.id==='active' && activeRunning ? '请先等待作品的后台任务结束' : '';
  const askRemove=(book:ShelfBook)=>{
    cancel();
    setSelected(null);
    setRemoving(book);
  };
  const confirmRemove=async (trashKey?:string)=>{
    if (!removing || !shelfActions || busy) return;
    const book=books.find(b=>b.id===removing.id);
    if (!book || book.filePath!==removing.filePath || book.recoveryKey!==removing.recoveryKey || removalBlock(book)) {
      setRemoving(null);
      return;
    }
    const pos=matching.indexOf(book);
    const neighbor=matching[pos+1] ?? matching[pos-1];
    if (await shelfActions.remove(book.id,trashKey)) {
      if (book===focus) select(neighbor?.id ?? '');
      if (favorites.includes(keyOf(book))) toggle(book);
      const key=book.recoveryKey || book.id;
      if (pins[key]) {
        const next={...pins};
        delete next[key];
        setPins(next);
        try {localStorage.setItem('inkscene-shelf-pins',JSON.stringify(next))} catch {}
      }
    }
    setRemoving(null);
  };
  return <div className={'bookshelf-page cinema-shelf '+(stage?'mode-stage':'mode-grid')}>
    <ShelfScenery preview={preview} paused={!!blocked || look.paused}/>
    <ShelfHeader {...{toolbar,busy,canOpenFile,open:onOpenFile,add:onImport,mode,look}} change={changeAppearance}
      settings={dialog==='settings'} configure={show=>setDialog(show?'settings':null)}
      home={()=>{setExpanded(undefined);setFilter(0);select('');mode(false)}}/>
    {focus && dialog==='choice' && <FramePicker title={focus.title} bookId={focus.id} project={currentBook}
      preview={preview} pin={pin} pick={pick} close={()=>setDialog(null)}/>}
    {removing && <DeleteBookDialog book={removing} dirty={removing.id==='active' && activeDirty}
      disabled={!!(busy || suspended || !shelfActions || removalBlock(removing))}
      close={()=>setRemoving(null)} confirm={confirmRemove}/>}
    {target && shelfActions && <ArtDialog title={target.title} close={() => setSelected(null)}>
      <div className="book-actions">
        {target.filename && <small title={target.filePath ?? ''}>{target.filename}</small>}
        {manageSeries && <>
          <button disabled={busy || activeRunning} onClick={action(()=>manageSeries(target.id,'manage'))}>
            <Library size={18}/>{target.series?'管理系列':'创建或加入系列'}<ChevronRight size={16}/>
          </button>
          {target.series && <button disabled={busy || activeRunning} onClick={action(()=>manageSeries(target.id,'cast'))}>
            <UsersRound size={18}/>系列角色库<ChevronRight size={16}/>
          </button>}
          {activeRunning && <small>后台任务完成后可管理系列</small>}
        </>}
        <div className="book-remove">
          <button disabled={busy || !!removalBlock(target)} title={removalBlock(target) || undefined}
            onClick={()=>askRemove(target)}><Trash2 size={17}/>删除作品</button>
        </div>
      </div>
    </ArtDialog>}
    <div className="cinema-landing">
      {stage && focus && <section className="bookshelf-hero" aria-label="作品预览">
        <div className="cinema-copy" key={focus.id}>
          <div className="cinema-kicker"><i/>{focus.demo?'A RENDEZVOUS IN THE RAIN':
            focus.series?<><span className="collection-kicker" title={focus.series.title}>{focus.series.title}</span> · 第 {focus.seriesRank ?? focus.series.volume} 部</>:focus.readingMode?modeNames[focus.readingMode]:'2VN'}</div>
          <h2 className={heroTitle.length>16?'long':heroTitle.length>6?'medium':''} title={focus.title}>{heroTitle}</h2>
          <p>{preview?.excerpt}</p>
          <div className="cinema-location"><BookOpen size={17}/><span>{focus.chapter || '从第一章开始'}</span>
            <i/>{focus.demo?'内置演示作品':focus.progress===100?'已读完':focus.progress||focus.started?'已读 '+focus.progress+'%':'尚未开始'}
            {focus.filename && <span title={focus.filePath??''}>{focus.filename}</span>}
          </div>
        </div>
        <div className="cinema-cta">
          <button className="wide-play" aria-label={readLabel(focus)} disabled={busy} onClick={focus.onOpen}><Play size={15} fill="currentColor"/>{startLabel(focus)}</button>
          {focus.chapters&&<button disabled={busy} onClick={focus.chapters}><ListTree size={18}/>章节目录</button>}
          {!focus.demo&&<button className="cinema-heart" aria-label={liked?'取消收藏当前作品':'收藏当前作品'} aria-pressed={liked} onClick={()=>toggle(focus)}><Heart size={19} fill={liked?'currentColor':'none'}/></button>}
        </div>
      </section>}
      <section className="cinema-rack" aria-labelledby="bookshelf-list-title">
        <div className="cinema-bar">
          {scope ? <div className="collection-trail">
            <button type="button" ref={backButton} onClick={leaveSeries} title="返回作品库 (Esc)"><ChevronLeft size={17}/>作品库</button>
            <span aria-hidden="true">/</span>
            <h1 id="bookshelf-list-title" title={scope.title}>{scope.title}</h1>
            <small>共 {matching.length} 部</small>
          </div> : <>
          <h1 id="bookshelf-list-title">作品库</h1>
          <div className="cinema-filters" role="group" aria-label="阅读状态">
            {['全部','阅读中','已读完','收藏'].map((label,i) => <button key={label} aria-pressed={i===filter}
              onClick={()=>{setFilter(i);select('')}}>{label}</button>)}
          </div></>}
          <ShelfNavigation remove={focus && shelfActions && !blocked && !removalBlock(focus) ? ()=>askRemove(focus) : undefined}
            removeHint={removalBlock(focus) || '删除《'+focus?.title+'》'} index={index} count={matching.length} step={step}
            paused={look.paused} pause={()=>change({paused:!look.paused})} choose={()=>setDialog('choice')}/>
        </div>
        <div className={'volumes'+(scope ? ' volume-selection' : '')} key={scope?.id ?? filter} ref={rail}>{matching.map(book =>
          <BookCard key={book.id} book={book} busy={busy} liked={favorites.includes(keyOf(book))} toggle={()=>toggle(book)}
            count={badges.get(book.id)} browse={()=>browse(book)} inSeries={!!scope}
            current={focus===book} enter={()=>hover(book.id)} leave={cancel} select={()=>select(book.id)}
            detailChanged={open=>setDialog(open?'detail':null)}/>)}
        </div>
        {!focus && loaded && <div className="cinema-empty">没有符合条件的作品<button onClick={()=>setFilter(0)}>显示全部</button></div>}
      </section>
    </div>
    <section className="cinema-extras">
      {fileActions && <div className="cinema-files">{fileActions}</div>}
      {seriesPanel}
      <div className="shelf-footer">
        <button type="button" className="shelf-link" disabled={busy} onClick={onDemo}><BookOpen size={16}/>体验演示项目</button>
        {canRecover && <button type="button" className="shelf-link" disabled={busy} onClick={onRecover}>恢复上次实时阅读</button>}
      </div>
    </section>
  </div>;
}
