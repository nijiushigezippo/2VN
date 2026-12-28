import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  ArrowLeft, BookOpen, Check, ChevronLeft, ChevronRight, ChevronsRight, EyeOff,
  Heart, LayoutGrid, LibraryBig, List, ListTree, Maximize, Minimize, Moon, Pause, Play, Plus,
  RotateCcw, Search, SlidersHorizontal, Sun, Upload, X
} from 'lucide-react';
import { action, chapterIndex, progress, readFile, samples, story, type Story } from './stories';

const themes = [
  { id: 'classic', name: '经典', icon: LibraryBig, title: '经典 · 原版风格对照' },
  { id: 'day', name: '晴昼', icon: Sun, title: '晴昼 · 浅色玻璃' },
  { id: 'night', name: '月夜', icon: Moon, title: '月夜 · 深色玻璃' },
] as const;
type Theme = (typeof themes)[number]['id'];
const defaults = { blur: 14, density: 44, font: 22 };
type Settings = typeof defaults;
const filters = ['全部', '阅读中', '已读完', '收藏'];
type Popup = 'settings' | 'import' | 'chapters' | null;

export function Brand() {
  return <div className="brand">
    <svg viewBox="0 0 48 44" fill="none" aria-hidden="true">
      <path d="M23.9 38C19 33 11 31 3 32V9c8 0 15 3 21 9 5-6 12-9 21-9v23c-8-1-16 1-21 6Z" stroke="currentColor" strokeWidth="2.3" strokeLinejoin="round"/>
      <path fill="currentColor" d="M8 26V15l8 6 5-2 3 3 5-6 4 4 8-6v13q-10-1-17 6-7-7-16-7Z" opacity=".52"/>
      <path d="m6 28 8-7 5 4 9-10 6 7 7-5v10c-7 0-12 2-17 6-6-4-11-6-18-5Z" fill="currentColor"/>
      <path fill="currentColor" d="M21 1q.8 6 6 7-5.2 1-6 7-1-6-6-7 5-1 6-7Z"/>
    </svg>
    墨境<small>INKSCENE</small>
  </div>;
}

function Themes({ theme, change }: { theme: Theme; change(value: Theme): void }) {
  return <div className="segments glass themes" role="group" aria-label="界面风格">
    {themes.map(({id, name, title, icon: Icon}) =>
      <button key={id} aria-pressed={theme === id} title={title} onClick={() => change(id)}>
        <Icon size={16}/>{name}
      </button>)}
  </div>;
}

export function Art({ cover }: { cover: number }) {
  return <span className="art" aria-hidden="true" data-art={cover}>
    <span style={{backgroundPosition: (cover % 2) * 100 + '% ' + Math.floor(cover / 2) * 50 + '%'}}/>
  </span>;
}

export function HeartButton({ book, toggle }: { book: Story; toggle(): void }) {
  const label = (book.liked ? '取消收藏' : '收藏') + '《' + book.title + '》';
  return <button className="round heart" aria-label={label} aria-pressed={book.liked} title={label} onClick={toggle}>
    <Heart size={17} fill={book.liked ? 'currentColor' : 'none'}/>
  </button>;
}

export function Track({ value }: { value: number }) {
  return <div className="track"><span><i style={{width: value + '%'}}/></span>{value}%</div>;
}

function Card({ book, open, toggle }: { book: Story; open(read: boolean): void; toggle(): void }) {
  const chapter = book.chapters[chapterIndex(book)].name;
  const again = progress(book) === 100;
  const Icon = again ? RotateCcw : Play;
  return <article className="card glass" onPointerMove={e => {
    if (e.pointerType !== 'mouse') return;
    const rect = e.currentTarget.getBoundingClientRect();
    e.currentTarget.style.setProperty('--glint-x', (e.clientX - rect.left) + 'px');
    e.currentTarget.style.setProperty('--glint-y', (e.clientY - rect.top) + 'px');
  }}>
    <button className="cover" aria-label={'查看《' + book.title + '》'} onClick={() => open(false)}>
      <Art cover={book.cover}/>
      <span className="lettering">
        <strong>{book.title}</strong>
        {book.subtitle && <small>{book.subtitle}</small>}
      </span>
    </button>
    <HeartButton book={book} toggle={toggle}/>
    <div className="meta">
      <div className="resume">
        <strong className="book-name">{book.title}</strong>
        <span className="chapter" title={chapter}><BookOpen size={15}/><span>{chapter}</span></span>
        <Track value={progress(book)}/>
      </div>
      <button className="quick" aria-label={action(book) + '《' + book.title + '》'} onClick={() => open(true)}>
        <Icon size={15} fill={again ? 'none' : 'currentColor'}/>{action(book)}
      </button>
    </div>
  </article>;
}

export function Panel({ name, type, close, children }: {
  name: string; type: string; close(): void; children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return <dialog ref={dialog} aria-label={name} className={'panel glass ' + type}
    onCancel={close} onClick={e => { if (e.target === e.currentTarget) close(); }}>
    <div className="panel-body">
      <div className="panel-title"><h2>{name}</h2>
        <button className="round" aria-label="关闭" onClick={close}><X size={20}/></button>
      </div>
      {children}
    </div>
  </dialog>;
}

function Adjust({ theme, change, prefs, update }: {
  theme: Theme; change(value: Theme): void; prefs: Settings; update(prefs: Settings): void;
}) {
  function slider(key: keyof Settings, name: string, min: number, max: number, unit: string) {
    return <label className="slider">
      <span>{name}<output>{prefs[key]} {unit}</output></span>
      <input type="range" min={min} max={max} value={prefs[key]}
        onChange={e => update({ ...prefs, [key]: Number(e.target.value) })}/>
    </label>;
  }
  return <>
    <Themes theme={theme} change={change}/>
    {theme === 'classic' ? <p>选择晴昼或月夜，试试玻璃的通透程度。</p> : <>
      {slider('blur', '磨砂强度', 0, 48, 'px')}
      {slider('density', '面板不透明度', 18, 90, '%')}
    </>}
    {slider('font', '阅读字号', 16, 32, 'px')}
    <p className="specimen" style={{ fontSize: prefs.font }}>檐下雨声，落入长巷。</p>
    <button className="text-btn" onClick={() => update(defaults)}><RotateCcw size={15}/>恢复默认参数</button>
  </>;
}

export function ImportForm({ add }: { add(book: Story): void }) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [cover, setCover] = useState(0);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  async function load(file: File) {
    setError('');
    setLoading(true);
    try {
      const text = await readFile(file);
      if (!text.trim()) throw new Error('这个文件没有正文，请重新选择。');
      setBody(text);
      setTitle(file.name.replace(/\.txt$/i, ''));
    } catch (e) { setError((e as Error).message); }
    finally { setLoading(false); }
  }
  return <form onSubmit={e => {
    e.preventDefault();
    try { add(story(title.trim() || '未命名作品', cover, body)); }
    catch (e) { setError((e as Error).message); }
  }}>
    <p>仅在当前页面试读，关闭或刷新后清空。不会上传原文或调用 AI。</p>
    <div className="file-row">
      <input type="text" aria-label="作品名称" placeholder="作品名称" value={title} onChange={e => setTitle(e.target.value)}/>
      <label className="file-button glass"><Upload size={16}/>选择 TXT
        <input type="file" accept=".txt,text/plain" aria-label="选择 TXT" disabled={loading}
          onChange={e => { const file = e.target.files?.[0]; if (file) void load(file); e.target.value = ''; }}/>
      </label>
    </div>
    <textarea placeholder="也可以直接粘贴小说正文…" aria-label="小说正文" value={body} onChange={e => {setBody(e.target.value); setError('');}}/>
    <span>选择试读封面</span>
    <div className="choices">
      {samples.map(({cover: id, title: name}) => <button key={id} type="button" aria-pressed={cover === id}
        aria-label={name + '封面'} onClick={() => setCover(id)}><Art cover={id}/>{cover === id && <Check size={17}/>}</button>)}
    </div>
    {error && <p className="error" role="alert">{error}</p>}
    <button className="primary" disabled={loading || !body.trim()}><Plus size={18}/>加入体验书库</button>
  </form>;
}

export function App() {
  const [theme, change] = useState<Theme>('night');
  const [prefs, update] = useState(defaults);
  const [books, setBooks] = useState(samples);
  const [filter, select] = useState(0);
  const [query, search] = useState('');
  const [list, setList] = useState(false);
  const [popup, setPopup] = useState<Popup>(null);
  const [current, setCurrent] = useState(-1);
  const [reading, setReading] = useState(false);
  const [hidden, hide] = useState(false);
  const [auto, setAuto] = useState(false);
  const [full, setFull] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const stageRef = useRef<HTMLElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  const book = books[current];
  const chapter = book?.chapters[chapterIndex(book)];
  const atEnd = book && book.page === book.pages.length - 1;
  const vars = { '--blur': prefs.blur + 'px', '--opacity': prefs.density / 100, '--font': prefs.font + 'px' } as CSSProperties;

  function edit(id: number, patch: Partial<Story>) {
    setBooks(items => items.map((b, i) => i === id ? {...b, ...patch} : b));
  }
  function resetFilter() { select(0); search(''); }
  function read(id: number, page?: number) {
    const b = books[id];
    edit(id, {page: page ?? (b.page === b.pages.length - 1 ? 0 : Math.max(0, b.page))});
    setReading(true);
    setPopup(null);
    hide(false);
    setAuto(false);
    requestAnimationFrame(() => stageRef.current?.focus());
  }
  function open(id: number, quick: boolean) {
    origin.current = document.activeElement as HTMLElement;
    setCurrent(id);
    if (quick) read(id);
    else requestAnimationFrame(() => stageRef.current?.focus());
  }
  function back() {
    setAuto(false);
    setReading(false);
    hide(false);
    setCurrent(-1);
    requestAnimationFrame(() => {
      if (origin.current?.isConnected) origin.current.focus({preventScroll: true});
      else input.current?.focus({preventScroll: true});
    });
  }
  function next() {
    if (hidden) hide(false);
    else if (atEnd) back();
    else edit(current, { page: book.page + 1 });
  }

  useEffect(() => {
    const resize = () => setFull(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', resize);
    return () => document.removeEventListener('fullscreenchange', resize);
  }, []);
  useEffect(() => {
    if (!reading || !auto || popup || hidden) return;
    if (atEnd) { setAuto(false); return; }
    const timer = setTimeout(next, Math.max(3500, book.pages[book.page].text.length * 150));
    return () => clearTimeout(timer);
  }, [reading, auto, popup, hidden, book]);
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (popup || e.isComposing) return;
      if (!book && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault(); input.current?.select(); return;
      }
      if (e.key === 'Escape') {
        if (hidden) hide(false);
        else if (book) back();
        else { search(''); input.current?.blur(); }
        return;
      }
      if (!reading || e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); read(current, Math.max(0, book.page - 1)); }
      if (e.key === 'ArrowRight' || (e.key === ' ' && !(e.target instanceof HTMLButtonElement))) {
        e.preventDefault(); next();
      }
    }
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  });

  const shown = books.map((b, id) => ({ b, id })).filter(({b}) => {
    const status = [true, b.page >= 0 && progress(b) < 100, progress(b) === 100, b.liked];
    const key = query.trim().toLowerCase();
    return status[filter] && (!key || b.title.toLowerCase().includes(key) || b.chapters.some(ch => ch.name.toLowerCase().includes(key)));
  });
  const tools = <>
    <button className="round" title="外观设置" aria-label="外观设置" onClick={() => setPopup('settings')}><SlidersHorizontal size={19}/></button>
    {document.fullscreenEnabled && <button className="round" aria-label={full ? '退出全屏' : '全屏'} title={full ? '退出全屏' : '全屏'}
      onClick={() => full ? document.exitFullscreen() : document.documentElement.requestFullscreen()}>
      {full ? <Minimize size={18}/> : <Maximize size={18}/>}
    </button>}
  </>;

  return <div className={'app ' + theme} style={vars}>
    <div className="sky" aria-hidden="true"/>
    <div className="shelf" style={{visibility: book ? 'hidden' : 'visible'}}>
      <header><div className="wrap top">
        <Brand/>
        <label className="search glass">
          <Search size={17}/>
          <input ref={input} placeholder="搜索作品或章节" aria-label="搜索作品或章节" value={query} onChange={e => search(e.target.value)}/>
          {query ? <button className="round" aria-label="清空搜索" onClick={() => {search(''); input.current?.focus();}}><X size={15}/></button> : <kbd>Ctrl K</kbd>}
        </label>
        <div className="tools"><Themes theme={theme} change={change}/><i/>{tools}</div>
      </div></header>
      <main className="wrap">
        <div className="shelf-head">
          <h1>作品库<small aria-live="polite">{shown.length} 部</small></h1>
          <div className="segments glass filters" role="group" aria-label="阅读状态">
            {filters.map((name, idx) => <button key={name} aria-pressed={idx === filter} onClick={() => select(idx)}>
              {idx === 3 && <Heart size={14}/>}{name}
            </button>)}
          </div>
          <div className="actions">
            <div className="segments glass layouts" role="group" aria-label="展示方式">
              <button aria-label="海报视图" title="海报视图" aria-pressed={!list} onClick={() => setList(false)}><LayoutGrid size={17}/></button>
              <button aria-label="列表视图" title="列表视图" aria-pressed={list} onClick={() => setList(true)}><List size={19}/></button>
            </div>
            <button className="primary" onClick={() => setPopup('import')}><Plus size={19}/>导入小说</button>
          </div>
        </div>
        <div className={list ? 'books list' : 'books posters'}>
          {shown.map(({b, id}) => <Card key={id} book={b} open={quick => open(id, quick)} toggle={() => edit(id, {liked: !b.liked})}/>)}
        </div>
        {!shown.length && <section className="empty glass">
          <BookOpen size={35}/><h2>{query ? '没有匹配的作品或章节' : '这里还没有作品'}</h2>
          <button className="primary" onClick={resetFilter}>显示全部作品</button>
        </section>}
      </main>
    </div>
    {book && <section ref={stageRef} className={'stage' + (reading ? ' reading' : '')} tabIndex={-1} aria-label={book.title}>
      <Art cover={book.cover}/>
      {reading && <button className="canvas" aria-label={hidden ? '显示阅读面板' : atEnd ? '返回作品库' : '下一页'} onClick={next}/>}
      {!hidden && <>
        <nav className="stage-top">
          <button className="glass return" onClick={back}><ArrowLeft size={18}/>作品库</button>
          {reading && <strong>{book.title}<span> · {chapter.name}</span></strong>}
          <div className="glass stage-tools">
            <HeartButton book={book} toggle={() => edit(current, {liked: !book.liked})}/>{tools}
          </div>
        </nav>
        {!reading ? <article className="detail glass">
          <small>{book.subtitle || '墨境 · 本地试读'}</small>
          <h1>{book.title}</h1>
          <p>{book.pages[0].text}</p>
          <div className="location"><BookOpen size={16}/>{chapter.name}<span>{progress(book)}%</span></div>
          <div className="detail-actions">
            <button className="primary" onClick={() => read(current)}><Play size={16} fill="currentColor"/>{action(book)}</button>
            <button className="glass" onClick={() => setPopup('chapters')}><ListTree size={17}/>章节目录</button>
          </div>
        </article> :
        <article className="dialogue glass">
          <div className="dialogue-title"><span>✦</span>{chapter.name}<small>{book.page + 1} / {book.pages.length}</small></div>
            <button className="prose" onClick={next}>
            <span key={book.page} aria-live="polite">{book.pages[book.page].text}</span>
          </button>
          <div className="reader-controls">
            <button onClick={() => read(current, book.page - 1)} disabled={!book.page}><ChevronLeft size={17}/>回退</button>
            <button onClick={() => setPopup('chapters')}><ListTree size={17}/>目录</button>
            <button onClick={() => setAuto(!auto)} disabled={atEnd} aria-pressed={auto}>
              {auto ? <Pause size={16}/> : <ChevronsRight size={18}/>}{auto ? '暂停' : '自动'}
            </button>
            <button onClick={() => hide(true)}><EyeOff size={16}/>隐藏</button>
            <button onClick={next} className="advance">{atEnd ? '读完并返回' : '下一页'}<ChevronRight size={17}/></button>
          </div>
        </article>}
      </>}
    </section>}
    {popup && <Panel type={popup} name={{settings: '外观设置', import: '导入小说', chapters: '章节目录'}[popup]} close={() => setPopup(null)}>
      {popup === 'settings' && <Adjust theme={theme} change={change} prefs={prefs} update={update}/>}
      {popup === 'import' && <ImportForm add={newBook => {
        setBooks([newBook, ...books]); resetFilter(); setPopup(null); window.scrollTo(0, 0);
      }}/>}
      {popup === 'chapters' && <div className="contents">
        {book.chapters.map((c, i) => <button key={i} aria-current={i === chapterIndex(book)} onClick={() => read(current, c.start)}>
          {c.name}<ChevronRight size={17}/>
        </button>)}
      </div>}
    </Panel>}
  </div>;
}

