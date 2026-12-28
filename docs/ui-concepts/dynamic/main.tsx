import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ArrowLeft, BookOpen, ChevronLeft, ChevronRight, ChevronsRight, Clapperboard, EyeOff,
  FileBox, Image as Picture, LayoutGrid, ListTree, Maximize, Minimize, Pause, Play,
  Plus, RotateCcw, Search, SlidersHorizontal, X
} from 'lucide-react';
import { Art, Brand, HeartButton, ImportForm, Panel, Track } from '../glass/demo';
import { action, chapterIndex, progress } from '../glass/stories';
import { available, imageFor, initial, loadVolume, volume, type Volume } from './library';
import { Scenery } from './scene';

const defaults = { motion: true, blur: 14, density: 46, font: 22 };
const filterNames = ['全部', '阅读中', '已读完', '收藏'];
const panelNames = { settings:'外观设置', import:'导入作品', chapters:'章节目录', choice:'书库预览画面' };
const pad = (num:number) => String(num).padStart(2,'0');
type Mode = 'stage' | 'grid';

function ProjectImport({add}:{add(b:Volume):void}) {
  const [error,showError] = useState('');
  const [busy,setBusy] = useState(false);
  const [txt,showTxt] = useState(false);
  async function open(file:File) {
    setBusy(true);
    showError('');
    try { add(await loadVolume(file)); }
    catch (err) { showError(err instanceof Error && !/JSON|undefined|object|properties/i.test(err.message) ?
      err.message : '无法解析该作品，请确认文件完整。'); }
    finally { setBusy(false); }
  }
  return <>
    <div className="segments glass import-types">
      <button aria-pressed={!txt} disabled={busy} onClick={()=>showTxt(false)}>墨境项目</button>
      <button aria-pressed={txt} disabled={busy} onClick={()=>showTxt(true)}>TXT 或粘贴正文</button>
    </div>
    {txt ? <ImportForm add={s=>add(volume(s))}/> : <div className="bundle-import">
      <p>以只读方式预览 .inkscene 作品，使用文件内保存的进度和已审核画面。阅读记录、收藏及预览设置仅在当前页面有效。</p>
      <label className="file-button glass"><FileBox size={25}/>{busy ? '正在读取作品…' : '选择 .inkscene 文件'}
        <input aria-label="选择墨境项目" type="file" accept=".inkscene" disabled={busy}
          onChange={e=>{const f=e.target.files?.[0]; if(f) void open(f); e.target.value='';}}/>
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      <p>不会上传文件、启动生成任务或改写原项目。</p>
    </div>}
  </>;
}

function App() {
  const [books,setBooks]=useState(initial);
  const [selected,choose]=useState(initial[0].id);
  const [layout,arrange]=useState<Mode>('stage');
  const [query,search]=useState('');
  const [filter,select]=useState(0);
  const [panel,show]=useState<keyof typeof panelNames|null>(null);
  const [prefs,update]=useState(defaults);
  const [reader,enter]=useState<string|null>(null);
  const [hidden,hide]=useState(false);
  const [auto,play]=useState(false);
  const [fullscreen,full]=useState(false);
  const [asleep,sleep]=useState(document.hidden);
  const [searching,find]=useState(false);
  const field=useRef<HTMLInputElement>(null);
  const strip=useRef<HTMLDivElement>(null);
  const stage=useRef<HTMLElement>(null);
  const delay=useRef<number>();
  const key=query.trim().toLowerCase();
  const shown=books.filter(b=>[true,b.page>=0 && progress(b)<100,progress(b)===100,b.liked][filter] &&
    (!key || b.title.toLowerCase().includes(key) || b.chapters.some(c=>c.name.toLowerCase().includes(key))));
  const book=reader ? books.find(b=>b.id===reader)! : shown.find(b=>b.id===selected) ?? shown[0];
  const index=shown.indexOf(book);
  const hero=layout==='stage';
  const end=book && book.page===book.pages.length-1;
  const chapter=book?.chapters[chapterIndex(book)];
  const vars={'--blur':prefs.blur+'px','--opacity':prefs.density/100,'--font':prefs.font+'px'} as CSSProperties;
  const chapterOpen=()=>show('chapters');
  function edit(b:Volume, changes:Partial<Volume>) {
    setBooks(items=>items.map(item=>item.id===b.id?{...item,...changes}:item));
  }
  function clearFilter() { search('');select(0);find(false); }
  function cancelHover() { window.clearTimeout(delay.current); }
  function preview(b:Volume,hover=false) {
    cancelHover();
    if(hover) delay.current=window.setTimeout(()=>choose(b.id),250);
    else choose(b.id);
  }
  function move(step:number) {
    if(!book || reader || panel) return;
    const target=shown[(index+step+shown.length)%shown.length];
    preview(target);
    const el=strip.current?.querySelector<HTMLButtonElement>('[data-id="'+target.id+'"] .cover');
    el?.focus({preventScroll:true});
    el?.scrollIntoView({block:'nearest',inline:'nearest',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
  }
  function read(b:Volume,page?:number) {
    preview(b);
    enter(b.id);
    show(null);play(false);hide(false);
    const destination=page??(progress(b)===100?0:Math.max(b.page,0));
    edit(b,{page:destination, choice:b.choice && b.choice.page<=destination?b.choice:undefined});
    requestAnimationFrame(()=>stage.current?.focus({preventScroll:true}));
  }
  function back() {
    enter(null);play(false);hide(false);
    requestAnimationFrame(()=>strip.current?.querySelector<HTMLButtonElement>('[aria-current=true] .cover')?.focus({preventScroll:true}));
  }
  function next() {
    if(hidden) hide(false);
    else if(end) back();
    else edit(book,{page:book.page+1});
  }
  function add(b:Volume) {
    setBooks(items=>[b,...items]);preview(b);clearFilter();show(null);
    strip.current?.scrollTo(0,0);window.scrollTo(0,0);
  }
  useEffect(()=>{
    const onFull=()=>full(Boolean(document.fullscreenElement));
    const visible=()=>sleep(document.hidden);
    document.addEventListener('fullscreenchange',onFull);
    document.addEventListener('visibilitychange',visible);
    return ()=>{
      cancelHover();
      document.removeEventListener('fullscreenchange',onFull);
      document.removeEventListener('visibilitychange',visible);
    };
  },[]);
  useEffect(()=>{
    cancelHover();
  },[layout,panel,reader,filter,query]);
  useEffect(()=>{
    if(!reader||!auto||hidden||panel||asleep) return;
    if(end) { play(false);return; }
    const id=setTimeout(next,Math.max(3500,book.pages[book.page].text.length*150));
    return ()=>clearTimeout(id);
  },[reader,book,auto,panel,hidden,asleep]);
  useEffect(()=>{
    if(searching) field.current?.focus();
  },[searching]);
  useEffect(()=>{
    function keydown(e:KeyboardEvent) {
      if(panel||e.isComposing) return;
      if(!reader && (e.ctrlKey||e.metaKey) && e.key.toLowerCase()==='k') {
        e.preventDefault();find(true);field.current?.select();return;
      }
      if(e.key==='Escape') {
        if(hidden) hide(false);
        else if(reader) back();
        else {search('');find(false);}
        return;
      }
      if(e.target instanceof HTMLInputElement || e.ctrlKey || e.altKey || e.metaKey) return;
      if(!reader && book && (e.key==='ArrowRight'||e.key==='ArrowLeft')) {
        e.preventDefault();move(e.key==='ArrowRight'?1:-1);return;
      }
      if(!reader) return;
      if(e.key==='ArrowLeft') {e.preventDefault();read(book,Math.max(0,book.page-1));}
      if(e.key==='ArrowRight' || (e.key===' '&&!(e.target instanceof HTMLButtonElement))) {
        e.preventDefault();next();
      }
    }
    window.addEventListener('keydown',keydown);
    return ()=>window.removeEventListener('keydown',keydown);
  });
  const tools=<>
    <button className="round" title="外观设置" aria-label="外观设置" onClick={()=>show('settings')}><SlidersHorizontal size={19}/></button>
    {document.fullscreenEnabled && <button className="round full" title={fullscreen?'退出全屏':'全屏'} aria-label={fullscreen?'退出全屏':'全屏'}
      onClick={()=>fullscreen?document.exitFullscreen():document.documentElement.requestFullscreen()}>
      {fullscreen?<Minimize size={18}/>:<Maximize size={18}/>}
    </button>}
  </>;
  const run=(b:Volume)=> <button className="primary" onClick={()=>read(b)}>
    {progress(b)===100?<RotateCcw size={17}/>:<Play size={16} fill="currentColor"/>}{action(b)}
  </button>;
  return <div className={'app night dynamic '+(hero?'theater':'grid')+(reader?' playing':'')} style={vars}>
    <Scenery frame={book && imageFor(book,!!reader)} fallback={book?.scene} paused={!prefs.motion||asleep||!!reader||!!panel}/>
    <div className="shelf" style={{display:reader?'none':undefined}}>
      <header className={'mast'+(searching?' searching':'')}>
        <Brand/>
        <div className="modes segments glass" role="group" aria-label="书库布局">
          <button aria-pressed={hero} onClick={()=>arrange('stage')}><Clapperboard size={17}/>沉浸</button>
          <button aria-pressed={!hero} onClick={()=>arrange('grid')}><LayoutGrid size={16}/>网格</button>
        </div>
        <div className="utilities">
          {searching?<label className="lookup glass"><Search size={17}/>
            <input ref={field} placeholder="搜索作品或章节" aria-label="搜索作品或章节" value={query} onChange={e=>search(e.target.value)}/>
            <button className="round" aria-label="关闭搜索" onClick={()=>{search('');find(false);}}><X size={17}/></button>
          </label>:<button className="round" title="搜索作品或章节 (Ctrl K)" aria-label="搜索" onClick={()=>find(true)}><Search size={20}/></button>}
          <button className="add glass" aria-label="导入作品" onClick={()=>show('import')}><Plus size={18}/><span>导入作品</span></button>
          <i/>{tools}
        </div>
      </header>
      {hero && book && <div className="feature">
        <div key={book.id} className="feature-text">
          <div className="kicker"><i/>{book.subtitle|| (book.loaded?'INKSCENE':'TXT')}</div>
          <h1 title={book.title} className={book.title.length>7?'long':''}>{book.title}</h1>
          <p>{book.pages[Math.max(0,book.page)].text}</p>
          <div className="where"><BookOpen size={17}/><span>{chapter.name}</span><i/>{book.page===-1?'未开始':end?'已读完':'已读 '+progress(book)+'%'}</div>
        </div>
        <div className="start">
          {run(book)}
          <button className="glass toc" onClick={chapterOpen}><ListTree size={18}/>章节目录</button>
          <HeartButton book={book} toggle={()=>edit(book,{liked:!book.liked})}/>
        </div>
      </div>}
      <main className="rack">
        <div className="rackhead">
          <h2>作品库</h2>
          <div className="categories" role="group" aria-label="阅读状态">
            {filterNames.map((text,n)=><button key={text} aria-pressed={n===filter} onClick={()=>{select(n);strip.current?.scrollTo(0,0)}}>{text}</button>)}
          </div>
          {book && <div className="arrows">
            <button className="round choice-btn" title="书库预览画面" aria-label="书库预览画面" onClick={()=>show('choice')}><Picture size={18}/></button>
            <button className="round" title={prefs.motion?'暂停背景动效':'开启背景动效'} aria-label={prefs.motion?'暂停背景动效':'开启背景动效'} onClick={()=>update({...prefs,motion:!prefs.motion})}>
              {prefs.motion?<Pause size={15} fill="currentColor"/>:<Play size={15} fill="currentColor"/>}
            </button>
            <span><b>{pad(index+1)}</b> / {pad(shown.length)}</span>
            <button className="round" aria-label="上一部" disabled={shown.length<2} onClick={()=>move(-1)}><ChevronLeft size={20}/></button>
            <button className="round" aria-label="下一部" disabled={shown.length<2} onClick={()=>move(1)}><ChevronRight size={20}/></button>
          </div>}
        </div>
        <div className="rail" ref={strip} onScroll={cancelHover}>
          {shown.map(b=><article key={b.id} data-id={b.id} aria-current={book.id===b.id}
            onPointerEnter={e=>{if(e.pointerType==='mouse' && !panel && !reader)preview(b,true)}} onPointerLeave={cancelHover}
            onFocus={e=>{if(!reader&&e.target.matches(':focus-visible'))preview(b)}}>
            <button className="cover" aria-label={'预览《'+b.title+'》'} title={b.title+' · '+action(b)}
              onClick={e=>{
                if(book===b || !e.detail || matchMedia('(hover: hover)').matches) read(b);
                else preview(b);
              }}>
              {b.cover>=0?<Art cover={b.cover}/>:<Scenery frame={b.scene} thumbnail/>}
              <strong>{b.title}</strong>
            </button>
            {!hero && <>
              <HeartButton book={b} toggle={()=>edit(b,{liked:!b.liked})}/>
              <div className="meta">
                <div className="resume">
                  <span className="chapter"><BookOpen size={15}/><span>{b.chapters[chapterIndex(b)].name}</span></span>
                  <Track value={progress(b)}/>
                </div>
                {run(b)}
              </div>
            </>}
          </article>)}
        </div>
        {!book && <section className="empty glass"><BookOpen size={34}/><h2>没有匹配的作品</h2>
          <button className="primary" onClick={clearFilter}>显示全部作品</button></section>}
      </main>
    </div>

    {reader && <section tabIndex={-1} ref={stage} className="stage reading" aria-label={book.title}>
      <button className="canvas" aria-label={hidden?'显示阅读面板':'翻页'} onClick={next}/>
      {!hidden&&<>
        <nav className="stage-top">
          <button className="glass return" onClick={back}><ArrowLeft size={18}/>作品库</button>
          <strong>{book.title}<span> · {chapter.name}</span></strong>
          <div className="glass stage-tools">
            <HeartButton book={book} toggle={()=>edit(book,{liked:!book.liked})}/>{tools}
          </div>
        </nav>
        <article className="dialogue glass">
          <div className="dialogue-title"><span>✦</span>{chapter.name}<small>{book.page+1} / {book.pages.length}</small></div>
          <button className="prose" onClick={next}><span key={book.page} aria-live="polite">{book.pages[book.page].text}</span></button>
          <div className="reader-controls">
            <button disabled={!book.page} onClick={()=>read(book,book.page-1)}><ChevronLeft size={17}/>回退</button>
            <button onClick={chapterOpen}><ListTree size={17}/>目录</button>
            <button onClick={()=>play(!auto)} disabled={end} aria-pressed={auto}>{auto?<Pause size={16}/>:<ChevronsRight size={18}/>}{auto?'暂停':'自动'}</button>
            <button onClick={()=>hide(true)}><EyeOff size={16}/>隐藏</button>
            <button onClick={next} className="advance">{end?'读完并返回':'下一页'}<ChevronRight size={17}/></button>
          </div>
        </article>
      </>}
    </section>}

    {panel && <Panel type={panel} name={panelNames[panel]} close={()=>show(null)}>
      {panel==='import' && <ProjectImport add={add}/>}
      {panel==='chapters' && <div className="contents">
        {book.chapters.map((c,n)=><button key={n} aria-current={chapterIndex(book)===n} onClick={()=>read(book,c.start)}>{c.name}<ChevronRight size={16}/></button>)}
      </div>}
      {panel==='choice' && <div className="contents">
        <p>《{book.title}》仅显示当前阅读位置之前解锁的画面。</p>
        <button aria-current={!book.choice} onClick={()=>{edit(book,{choice:undefined});show(null)}}>自动选择最近的特写</button>
        {[book.scene,...available(book)].map((f,i)=><button key={i} aria-current={book.choice===f} onClick={()=>{edit(book,{choice:f});show(null)}}>
          <div className="choice-thumb"><Scenery frame={f} thumbnail/></div>
          <span>{i?book.chapters[book.pages[f.page].chapter].name+' · 第 '+(f.page+1)+' 页':f.source||f.tile!=null?'场景封面':'纯色渐变'}</span>
        </button>)}
      </div>}
      {panel==='settings' && <>
        <label className="motion-setting">背景缓慢缩放<input type="checkbox" checked={prefs.motion} onChange={e=>update({...prefs,motion:e.target.checked})}/></label>
        <p>悬停 0.25 秒预览作品，按 ← → 切换。系统开启减少动态效果时，缩放和淡入将停用。</p>
        {([['blur','磨砂强度',0,36,'px'],['density','面板不透明度',20,90,'%'],['font','阅读字号',16,32,'px']] as const).map(([k,name,min,max,unit])=>
          <label className="slider" key={k}><span>{name}<output>{prefs[k]} {unit}</output></span>
            <input type="range" min={min} max={max} value={prefs[k]} onChange={e=>update({...prefs,[k]:Number(e.target.value)})}/>
          </label>)}
        <p className="specimen" style={{fontSize:prefs.font}}>檐下雨声，落入长巷。</p>
        <button className="text-btn" onClick={()=>update(defaults)}><RotateCcw size={15}/>恢复默认参数</button>
      </>}
    </Panel>}
  </div>;
}
createRoot(document.getElementById('root')!).render(<App/>);
